import { randomUUID } from "node:crypto";
import {
  type AuthorizationAction,
  authMeResponseSchema,
  bootstrapRequestSchema,
  bootstrapResponseSchema,
  clampDisplayName,
  conversationDeletionParamsSchema,
  issuePasswordResetRequestSchema,
  issuePasswordResetResponseSchema,
  LOGIN_FLOW_COOKIE_NAME,
  LOGIN_LINK_SESSION_MAX_AGE_MINUTES,
  linkMyLoginMethodParamsSchema,
  listMyLoginMethodsResponseSchema,
  loginMethodsResponseSchema,
  loginProviderParamsSchema,
  loginRequestSchema,
  loginResponseSchema,
  memberParamsSchema,
  myLoginMethodParamsSchema,
  normalizeEmail,
  PASSWORD_RESET_TTL_MINUTES,
  type PermissionSource,
  passwordResetRequestSchema,
  passwordResetResponseSchema,
  providerLoginCallbackRequestSchema,
  providerLoginCallbackResponseSchema,
  type ReauthAction,
  scheduleConversationDeletionRequestSchema,
  scopesForRole,
  setupLinkCheckRequestSchema,
  startMyLoginMethodLinkRequestSchema,
  startProviderInviteRequestSchema,
  startProviderLoginResponseSchema,
  storedWorkspaceSettingsSchema,
  transferPrimaryOwnerRequestSchema,
  unlinkMyLoginMethodResponseSchema,
  updateAuthMeRequestSchema,
  type WebSessionId,
  type Workspace,
  type WorkspaceRole,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  ASSIGNABLE_ACTIONS,
  type AuthorizationPolicy,
  callerFor,
  passwordClosedTo as closedToPassword,
  currentPasswordAccepted,
  guestUse,
  holdsWorkspacePermission,
  type IdentityStore,
  type LinkProof,
  type LoginMethodStore,
  type LoginSettingsStore,
  MANAGEMENT_ROLES,
  messageOf,
  NOT_FOUND,
  PasswordSignIn,
  type PermissionReader,
  PRIMARY_OWNER,
  type ProfileStore,
  passwordLoginAccepted,
  passwordResetIssueDenial,
  permissionEffect,
  photoUrlOf,
  type ResolvedWebSession,
  requirePermitted,
  SessionServiceError,
  type WorkspaceRow,
} from "@werft-ai/platform";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import {
  type ApiRouter,
  apiRoute,
  ingestThenStopClock,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  browserRequestViolation,
  clearWebSessionCookie,
  generatePasswordResetToken,
  generateWebSessionToken,
  hashPassword,
  hashWebSessionToken,
  setWebSessionCookie,
  verifyPassword,
  WorkGate,
  webSessionCookie,
  webSessionInput,
} from "../../auth.ts";
import type { ClientNetwork } from "../../client-address.ts";
import type { createGooglePhotoSync } from "../../google-photo.ts";
import { GOOGLE_ISSUER, type OidcIdentity } from "../../oidc/index.ts";
import type { PasswordChecks } from "../../password-checks.ts";
import type { ProviderLogin } from "../../provider-login.ts";
import { rateLimited, requireParams, storageMapped } from "../errors.ts";
import { registerLoginSessionRoutes } from "./login-sessions.ts";
import { registerMemberPhotoRoute } from "./member-photo.ts";
import {
  type BookedDeletionsRead,
  readPersonalNotices,
} from "./personal-notices.ts";
import {
  clearLoginFlowCookie,
  PROVIDER_REJECTED,
  providerOff,
  providerStep,
  setLoginFlowCookie,
} from "./provider-flow.ts";
import {
  reauthRefused,
  registerReauthRoute,
  requireReauthActionPermitted,
  runReauthAction,
  type ScheduleDeletion,
} from "./reauth.ts";
import { registerViewMarkRoutes } from "./view-marks.ts";

export interface AuthRouteDeps {
  permissionReader?: PermissionReader;
  identity: IdentityStore;
  /** Absent: no conversation is deleted here. */
  scheduleDeletion?: ScheduleDeletion;
  /** Absent: a new primary owner is told of none. */
  bookedDeletions?: BookedDeletionsRead;
  /** The same instance as invite acceptance's: one window for every account. */
  passwords: PasswordChecks;
  logger?: StructuredLogger;
  /** Absent: no provider sign-in; the list is empty and its routes 404. */
  providers?: ProviderLogin;
  /** How many callbacks may be calling a provider at once. */
  providerWork?: WorkGate;
  /** Absent: no sign-up by invite through a provider, no linking. */
  loginMethods?: LoginMethodStore;
  /** Absent: the login page is told passwords are open to everyone. */
  loginSettings?: Pick<LoginSettingsStore, "read">;
  /** Absent: no provider test can finish. */
  authorization?: AuthorizationPolicy;
  /** Absent: nobody renames themselves, and nobody has a photo. */
  profiles?: ProfileStore;
  /** Started after a Google sign-in, which does not wait for it. */
  syncPhoto?: ReturnType<typeof createGooglePhotoSync>;
}

/** The caller a web session is, on a route outside the auth middleware. */
function callerOf(session: ResolvedWebSession, requestId: string) {
  return callerFor(
    {
      kind: "user",
      id: session.userId,
      workspace_id: session.workspaceId,
      role: session.role,
      scopes: [...scopesForRole(session.role)],
    },
    { kind: "web" },
    requestId,
    undefined,
    session.sessionId as WebSessionId,
  );
}

/**
 * Whether the policy lets this web session change how people sign in now.
 * The decision is recorded like any other.
 */
async function sessionManagesSignIn(
  authorization: AuthorizationPolicy | undefined,
  session: ResolvedWebSession,
  requestId: string,
): Promise<boolean> {
  if (!authorization) return false;
  const caller = callerOf(session, requestId);
  const decision = await authorization.authorize({
    subject: caller.subject,
    action: "login_method.manage",
    resource: {
      kind: "workspace",
      id: session.workspaceId,
      owner_scope: session.workspaceId,
    },
    request_id: caller.requestId,
  });
  return decision.outcome === "allow";
}

const LINK_SESSION_MAX_AGE_MS = LOGIN_LINK_SESSION_MAX_AGE_MINUTES * 60 * 1000;

const INVALID_CREDENTIALS = "Invalid email or password";
const PASSWORD_RESET_TTL_MS = PASSWORD_RESET_TTL_MINUTES * 60 * 1000;
// The recovery routes keep no failure window. Their tokens are 256 bits
// (a setup link carries 32 random bytes), so a window adds nothing against
// guessing, and one with no address to key it on would be one window for
// every caller. Each network's request window (admitTokenRequest) is what
// bounds the hashing one network can make them do.

// The token is read on its own and checked before the rest of the body is
// validated, so a caller without it learns nothing about the schema and gets
// 401 rather than 400. A body that is not a JSON object cannot carry a
// token at all and stays a 400.
const setupTokenOnlySchema = z.looseObject({
  setup_token: z.unknown().optional(),
});

function invalidSetupLink(): SessionServiceError {
  return new SessionServiceError(
    "UNAUTHORIZED",
    "Setup link is unknown, expired or already used",
  );
}

/** The workspace management actions a person holds, from the policy's own table. */
export function permissionsOf(
  role: WorkspaceRole,
  primaryOwner: boolean,
  sources: readonly PermissionSource[] = [],
): AuthorizationAction[] {
  return (Object.keys(MANAGEMENT_ROLES) as AuthorizationAction[]).filter(
    (action) => holdsWorkspacePermission(role, action, sources, primaryOwner),
  );
}

function passwordSignIn(
  deps: Pick<AuthRouteDeps, "identity" | "loginSettings">,
): PasswordSignIn {
  return new PasswordSignIn({
    identity: deps.identity,
    loginSettings: deps.loginSettings,
    hashes: { hash: hashPassword, verify: verifyPassword },
    storage: storageMapped,
  });
}

/** The platform's rule, with an outage answered as these routes answer one. */
export function passwordClosedTo(
  loginSettings: Pick<LoginSettingsStore, "read"> | undefined,
  userId: string | null,
): Promise<boolean> {
  return closedToPassword(loginSettings, userId, storageMapped);
}

/** Reads leniently: a settings key this build does not know is left out, not refused. */
export function workspaceView(row: WorkspaceRow): Workspace {
  const settings = storedWorkspaceSettingsSchema.parse(row.settings);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    settings: {
      ...settings,
      slack_guest_enabled: guestUse.open && settings.slack_guest_enabled,
    },
    created_at: row.createdAt.toISOString(),
  };
}

/**
 * The signed-in user's current password, checked like a login: the same
 * per-email failure window and the same hashing gate. Returns the hash it
 * matched, for the store to confirm it has not changed since.
 */
async function reauthenticate(
  deps: {
    passwords: PasswordChecks;
    identity: IdentityStore;
    logger?: StructuredLogger | undefined;
  },
  who: { userId: string; email: string },
  password: string,
  client: ClientNetwork | null,
): Promise<string> {
  const { value, reservation } = await deps.passwords.guess(
    who.email,
    client,
    () => passwordSignIn(deps).checkCurrent(who.email, password),
  );
  const passwordHash = currentPasswordAccepted(value, who.userId);
  if (passwordHash === null) {
    deps.logger?.warn("Password check failed", { user_id: who.userId });
    throw new SessionServiceError("FORBIDDEN", "Current password is incorrect");
  }
  await reservation.succeeded();
  return passwordHash;
}

/** Mounted outside the auth middleware (public allowlist). */
export function registerPublicAuthRoutes(
  router: ApiRouter,
  deps: AuthRouteDeps,
) {
  const { passwords } = deps;
  const signInByPassword = passwordSignIn(deps);
  const providerWork = deps.providerWork ?? new WorkGate();

  apiRoute(router, "listLoginMethods", ingestThenStopClock, async (context) => {
    const providers = deps.providers;
    const buttons = providers
      ? await storageMapped(() => providers.buttons())
      : [];
    const settings = deps.loginSettings;
    return jsonWithSchema(context, loginMethodsResponseSchema, {
      // What the page shows, not what is enforced: a password sign-in is
      // checked against the settings in its own transaction.
      password: settings
        ? (await storageMapped(() => settings.read())).passwordLogin
        : "on",
      providers: buttons.map((button) => ({
        id: button.id,
        display_name: button.displayName,
      })),
    });
  });

  apiRoute(router, "checkSetupLink", ingestThenStopClock, async (context) => {
    await passwords.admitTokenRequest(passwords.clientOf(context));
    const body = await parseJsonBody(context, setupLinkCheckRequestSchema);
    const live = await signInByPassword.setupLinkIsLive(
      hashWebSessionToken(body.setup_token),
    );
    if (!live) throw invalidSetupLink();
    return context.body(null, 204);
  });

  apiRoute(router, "bootstrap", ingestThenStopClock, async (context) => {
    await passwords.admitTokenRequest(passwords.clientOf(context));
    const raw = await parseJsonBody(context, setupTokenOnlySchema);
    const token = typeof raw.setup_token === "string" ? raw.setup_token : null;
    // A live link exists only while no live admin does, so a caller without
    // one cannot tell an install with a live admin from one without.
    const tokenHash = token === null ? null : hashWebSessionToken(token);
    if (
      tokenHash === null ||
      !(await signInByPassword.setupLinkIsLive(tokenHash))
    ) {
      deps.logger?.warn("Bootstrap refused: setup link not live");
      throw invalidSetupLink();
    }
    const parsed = bootstrapRequestSchema.safeParse(raw);
    if (!parsed.success) {
      // The link stays live: a typo in the form is not a used install.
      throw new SessionServiceError("BAD_REQUEST", "Request body is invalid");
    }
    const body = parsed.data;
    const done = await signInByPassword.bootstrap(
      {
        userId: randomUUID(),
        email: normalizeEmail(body.email),
        displayName: body.display_name,
        workspaceId: randomUUID(),
        workspaceSlug: body.workspace_slug,
        workspaceName: body.workspace_name,
        setupTokenHash: tokenHash,
        receiptId: randomUUID(),
        requestId: context.get("requestId"),
        loginMethodId: randomUUID(),
      },
      body.password,
    );
    if (done.outcome === "already_done") {
      throw new SessionServiceError("BOOTSTRAP_DONE", "Bootstrap already done");
    }
    if (done.outcome === "link_invalid") throw invalidSetupLink();
    if (done.outcome === "email_mismatch") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "This setup link was issued for another email address",
      );
    }
    const { user, workspace, recovered } = done;
    deps.logger?.info(
      recovered ? "Bootstrap recovered an admin" : "Bootstrap completed",
      { user_id: user.id, workspace_id: workspace.id },
    );
    return jsonWithSchema(
      context,
      bootstrapResponseSchema,
      {
        user_id: user.id,
        workspace: workspaceView(workspace),
        role: "admin",
      },
      201,
    );
  });

  apiRoute(router, "resetPassword", ingestThenStopClock, async (context) => {
    await passwords.admitTokenRequest(passwords.clientOf(context));
    const body = await parseJsonBody(context, passwordResetRequestSchema);
    const receiptId = randomUUID();
    const reset = await passwords.hashing(() =>
      signInByPassword.resetPassword(
        {
          tokenHash: hashWebSessionToken(body.token),
          receiptId,
          requestId: context.get("requestId"),
        },
        body.password,
      ),
    );
    if (!reset) {
      deps.logger?.warn("Password reset refused: link invalid or expired");
      throw new SessionServiceError(
        "UNAUTHORIZED",
        "Password reset link is invalid or has expired",
      );
    }
    if (reset.outcome === "withdrawn") {
      deps.logger?.warn("Password reset refused: link withdrawn");
      throw new SessionServiceError(
        "FORBIDDEN",
        "This password reset link was withdrawn: whoever issued it can no longer reset this account. A new link has to come from an admin who may still issue one, or from the operator's recovery command.",
        undefined,
        { reason_code: "reset_link_withdrawn" },
      );
    }
    deps.logger?.info("Password reset completed", {
      user_id: reset.userId,
      workspace_id: reset.workspaceId,
    });
    return jsonWithSchema(context, passwordResetResponseSchema, {
      user_id: reset.userId,
      receipt_id: receiptId,
    });
  });

  apiRoute(router, "login", ingestThenStopClock, async (context) => {
    const violation = browserRequestViolation(context);
    if (violation) {
      throw new SessionServiceError("FORBIDDEN", `Refused: ${violation}`);
    }
    const body = await parseJsonBody(context, loginRequestSchema);
    const email = normalizeEmail(body.email);
    const { value, reservation } = await passwords.guess(
      email,
      passwords.clientOf(context),
      () => signInByPassword.check(email, body.password),
    );
    const accepted = passwordLoginAccepted(value);
    if (!accepted) {
      // The guess stays counted, so probing is bounded.
      deps.logger?.warn("Login failed", { has_user: value.found !== null });
      throw new SessionServiceError("UNAUTHORIZED", INVALID_CREDENTIALS);
    }
    const { user, membership, verifiedPasswordHash } = accepted;
    const token = generateWebSessionToken();
    const created = await storageMapped(() =>
      deps.identity.createWebSession({
        ...webSessionInput(context, token),
        userId: user.id,
        verifiedPasswordHash,
      }),
    ).catch((error: unknown) => {
      // An outage is not a guess here either.
      reservation.release();
      throw error;
    });
    if (!created) {
      // Passwords were closed to this person, or a reset or a disable
      // landed, after the checks above. It stays counted and is logged as a
      // wrong password is: neither the answer, the lockout nor the log may
      // say the password was right.
      deps.logger?.warn("Login failed", { has_user: true });
      throw new SessionServiceError("UNAUTHORIZED", INVALID_CREDENTIALS);
    }
    await reservation.succeeded();
    const { expiresAt } = created;
    setWebSessionCookie(context, token, expiresAt);
    return jsonWithSchema(context, loginResponseSchema, {
      user_id: user.id,
      workspace_id: membership.workspaceId,
      role: membership.role,
      scopes: [...scopesForRole(membership.role)],
      expires_at: expiresAt.toISOString(),
    });
  });

  const providerMapped = <T>(providerId: string, work: () => Promise<T>) =>
    providerStep(deps.logger, providerId, work);

  apiRoute(
    router,
    "startProviderLogin",
    ingestThenStopClock,
    async (context) => {
      const violation = browserRequestViolation(context);
      if (violation) {
        throw new SessionServiceError("FORBIDDEN", `Refused: ${violation}`);
      }
      const { id } = requireParams(context, loginProviderParamsSchema);
      const providers = deps.providers;
      if (!providers) throw providerOff();
      const flow = await providerMapped(id, () => providers.start(id));
      setLoginFlowCookie(context, flow.cookieValue);
      context.header("Cache-Control", "no-store");
      return jsonWithSchema(context, startProviderLoginResponseSchema, {
        authorization_url: flow.authorizationUrl,
      });
    },
  );

  apiRoute(
    router,
    "startProviderInvite",
    ingestThenStopClock,
    async (context) => {
      const violation = browserRequestViolation(context);
      if (violation) {
        throw new SessionServiceError("FORBIDDEN", `Refused: ${violation}`);
      }
      const { id } = requireParams(context, loginProviderParamsSchema);
      await passwords.admitTokenRequest(passwords.clientOf(context));
      const body = await parseJsonBody(
        context,
        startProviderInviteRequestSchema,
      );
      const providers = deps.providers;
      const methods = deps.loginMethods;
      if (!providers || !methods) throw providerOff();
      // An unknown token is a 256-bit guess; it answers like a revoked one,
      // as when a password redeems it.
      const invite = await storageMapped(() =>
        methods.inviteForSignUp(hashWebSessionToken(body.invite_token)),
      );
      if (invite.outcome !== "pending") {
        throw invite.outcome === "used"
          ? new SessionServiceError(
              "INVITE_USED",
              "This invite was already used",
            )
          : new SessionServiceError(
              "INVITE_EXPIRED",
              "This invite was revoked, replaced or has expired",
            );
      }
      const flow = await providerMapped(id, () =>
        providers.startInvite({ providerId: id, inviteId: invite.inviteId }),
      );
      setLoginFlowCookie(context, flow.cookieValue);
      context.header("Cache-Control", "no-store");
      return jsonWithSchema(context, startProviderLoginResponseSchema, {
        authorization_url: flow.authorizationUrl,
      });
    },
  );

  apiRoute(
    router,
    "providerLoginCallback",
    // One try per flow, whatever it ends in: the provider takes a code
    // once. Ahead of the body, so a refusal of the body clears it too.
    (context, next) => {
      clearLoginFlowCookie(context);
      return ingestThenStopClock(context, next);
    },
    async (context) => {
      const violation = browserRequestViolation(context);
      if (violation) {
        throw new SessionServiceError("FORBIDDEN", `Refused: ${violation}`);
      }
      await passwords.admitTokenRequest(passwords.clientOf(context));
      const body = await parseJsonBody(
        context,
        providerLoginCallbackRequestSchema,
      );
      const cookieValue = getCookie(context, LOGIN_FLOW_COOKIE_NAME);
      const providers = deps.providers;
      if (!providers) throw providerOff();
      const callback = {
        cookieValue,
        providerId: body.provider_id,
        code: body.code,
        state: body.state,
        responseIssuer: body.iss,
      };
      const purpose = providers.purposeOf(cookieValue);
      // These end only in the session they were started from. Read ahead of
      // the work slot: a storage outage here holds none.
      const sessionCookie =
        purpose === "test" || purpose === "link" || purpose === "reauth"
          ? webSessionCookie(context)
          : undefined;
      const session = sessionCookie
        ? await storageMapped(() =>
            deps.identity.resolveWebSession(hashWebSessionToken(sessionCookie)),
          )
        : null;
      // A test ends only for a session the policy still lets manage the
      // installation's settings: one that lost the power after starting the
      // test cannot finish it. Asked ahead of the work slot, as the session
      // is, and once more as the pass is written down.
      const tester =
        purpose === "test" &&
        session &&
        (await storageMapped(() =>
          sessionManagesSignIn(
            deps.authorization,
            session,
            context.get("requestId"),
          ),
        ))
          ? session
          : null;
      // The requests to the provider are made for anyone who asks.
      const slot = providerWork.tryAcquire();
      if (!slot) {
        throw rateLimited(1000, "Too many sign-ins in progress");
      }
      const releaseSlot = await slot;
      // What the flow ends in, once the provider has answered and the work
      // slot is given back.
      let end: () => Promise<Response>;
      try {
        if (purpose === "test") {
          // The session of this request has to be the one the test was
          // started from.
          const tested = await providerMapped(body.provider_id, () =>
            providers.finishTest({
              ...callback,
              owner: tester && {
                userId: tester.userId,
                sessionId: tester.sessionId,
                workspaceId: tester.workspaceId,
              },
              receiptId: randomUUID(),
              requestId: context.get("requestId"),
            }),
          );
          deps.logger?.info("Provider test sign-in", {
            provider_id: tested.providerId,
            passed: tested.test.passed,
            ...(tested.test.passed
              ? { recorded: tested.test.recorded }
              : { reason: tested.test.reason }),
          });
          context.header("Cache-Control", "no-store");
          return jsonWithSchema(context, providerLoginCallbackResponseSchema, {
            outcome: "tested",
            provider_id: tested.providerId,
            test: tested.test,
          });
        }
        if (purpose === "invite") {
          const answer = await providerMapped(body.provider_id, () =>
            providers.finishInvite(callback),
          );
          end = () => signUpByInvite(context, answer);
        } else if (purpose === "link") {
          const answer = await providerMapped(body.provider_id, () =>
            providers.finishLink({
              ...callback,
              session: session && {
                userId: session.userId,
                sessionId: session.sessionId,
              },
            }),
          );
          // finishLink refused a request with no session.
          if (!session) throw new Error("a link ended without its session");
          end = () => link(context, answer, session);
        } else if (purpose === "reauth") {
          const answer = await providerMapped(body.provider_id, () =>
            providers.finishReauth({ ...callback, session }),
          );
          // finishReauth refused a request with no session.
          if (!session) throw new Error("a reauth ended without its session");
          end = () => reauthenticated(context, answer, session);
        } else {
          const answer = await providerMapped(body.provider_id, () =>
            providers.finish(callback),
          );
          end = () => signIn(context, answer);
        }
      } finally {
        releaseSlot();
      }
      return end();
    },
  );

  type Answer = Awaited<ReturnType<ProviderLogin["finish"]>>;
  const refusedAfterAnswer = (providerId: string, reason: string) =>
    deps.logger?.warn("Provider sign-in refused", {
      provider_id: providerId,
      kind: reason === "provider_off_at_sign_in" ? "not_found" : "rejected",
      reason,
    });
  const linkRequired = () =>
    new SessionServiceError(
      "LOGIN_LINK_REQUIRED",
      "An account with this address exists, and this provider account cannot be connected to it",
    );
  /** No subject, address or token: the receipt holds the same. */
  const linkedByEmail = (
    providerId: string,
    userId: string,
    loginMethodId: string,
  ) =>
    deps.logger?.info("Login method linked by verified email", {
      provider_id: providerId,
      user_id: userId,
      login_method_id: loginMethodId,
    });
  const alreadyLinked = (reason: "login_method_linked" | "issuer_linked") =>
    new SessionServiceError(
      "ALREADY_EXISTS",
      reason === "issuer_linked"
        ? "Another account of this provider is connected to you already"
        : "This provider account is connected to a user already",
      undefined,
      { reason_code: reason },
    );

  /**
   * What a Google sign-in brings to a person's profile. Neither part can
   * fail the sign-in, which has already ended.
   */
  const updateProfile = async (
    context: Context,
    identity: OidcIdentity,
    person: { userId: string; workspaceId: string },
  ) => {
    if (identity.issuer !== GOOGLE_ISSUER) return;
    void deps.syncPhoto?.(person.userId, identity);
    const displayName = clampDisplayName(identity.name ?? "");
    if (!displayName) return;
    await deps.profiles
      ?.fillBlankName({
        userId: person.userId,
        workspaceId: person.workspaceId,
        displayName,
        receiptId: randomUUID(),
        requestId: context.get("requestId"),
      })
      .catch((error: unknown) =>
        deps.logger?.warn("Blank name not filled", {
          user_id: person.userId,
          error: messageOf(error),
        }),
      );
  };

  /** The end of an `invite` flow: the invite admits, the provider says who. */
  const signUpByInvite = async (
    context: Context,
    answer: Answer & { inviteId: string },
  ) => {
    const { provider, identity, admission } = answer;
    const methods = deps.loginMethods;
    if (!methods) throw providerOff();
    const token = generateWebSessionToken();
    const newLoginMethodId = randomUUID();
    const result = await storageMapped(() =>
      methods.signUpWithInvite({
        provider: { id: provider.id, configRevision: provider.configRevision },
        inviteId: answer.inviteId,
        issuer: identity.issuer,
        subject: identity.subject,
        vouchedEmail: admission.ownsEmail ? identity.email : null,
        name: clampDisplayName(identity.name ?? "") || null,
        newUserId: randomUUID(),
        newLoginMethodId,
        receiptId: randomUUID(),
        requestId: context.get("requestId"),
        session: webSessionInput(context, token),
      }),
    );
    switch (result.outcome) {
      case "provider_off":
        refusedAfterAnswer(provider.id, "provider_off_at_sign_in");
        throw providerOff();
      case "invite_gone":
        refusedAfterAnswer(provider.id, "invite_gone");
        throw new SessionServiceError("UNAUTHORIZED", PROVIDER_REJECTED);
      case "already_linked":
        refusedAfterAnswer(provider.id, "invite_account_linked");
        throw alreadyLinked("login_method_linked");
      case "link_required":
        deps.logger?.info("Provider sign-in needs linking to an account", {
          provider_id: provider.id,
        });
        throw linkRequired();
    }
    if (result.via === "verified_email") {
      linkedByEmail(provider.id, result.userId, newLoginMethodId);
    }
    deps.logger?.info("Provider sign-in", {
      provider_id: provider.id,
      user_id: result.userId,
      workspace_id: result.workspaceId,
      via: result.via === "invite" ? "invite_token" : result.via,
    });
    setWebSessionCookie(context, token, result.expiresAt);
    await updateProfile(context, identity, result);
    return jsonWithSchema(context, providerLoginCallbackResponseSchema, {
      outcome: "signed_in",
      user_id: result.userId,
      workspace_id: result.workspaceId,
      role: result.role,
      scopes: [...scopesForRole(result.role)],
      expires_at: result.expiresAt.toISOString(),
    });
  };

  /** The end of a `link` flow: one more way in for the session's user. */
  const link = async (
    context: Context,
    answer: Answer & { proof: LinkProof },
    session: { userId: string; sessionId: string; workspaceId: string },
  ) => {
    const { provider, identity, admission, proof } = answer;
    const methods = deps.loginMethods;
    if (!methods) throw providerOff();
    const result = await storageMapped(() =>
      methods.link({
        provider: { id: provider.id, configRevision: provider.configRevision },
        issuer: identity.issuer,
        subject: identity.subject,
        vouchedEmail: admission.ownsEmail ? identity.email : null,
        userId: session.userId,
        sessionId: session.sessionId,
        proof,
        workspaceId: session.workspaceId,
        newLoginMethodId: randomUUID(),
        requestId: context.get("requestId"),
      }),
    );
    switch (result.outcome) {
      case "sender_changed":
      case "other_account":
      case "already_used":
      case "method_unconfirmed":
        throw reauthRefused(deps.logger, session, result.outcome);
      case "provider_off":
        refusedAfterAnswer(provider.id, "provider_off_at_sign_in");
        throw providerOff();
      case "session_gone":
        refusedAfterAnswer(provider.id, "link_session_gone");
        throw new SessionServiceError("UNAUTHORIZED", PROVIDER_REJECTED);
      case "already_linked":
        throw alreadyLinked("login_method_linked");
      case "issuer_linked":
        throw alreadyLinked("issuer_linked");
    }
    deps.logger?.info("Login method linked", {
      provider_id: provider.id,
      user_id: session.userId,
      login_method_id: result.loginMethodId,
      confirmed: result.confirmed,
    });
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, providerLoginCallbackResponseSchema, {
      outcome: "linked",
      provider_id: provider.id,
    });
  };

  /**
   * On from signing in again to the provider being connected. What was proved
   * goes along in the flow's sealed cookie; `link` asks it again at the end.
   */
  const startProvenLink = async (
    context: Context,
    providerId: string,
    proof: LinkProof,
    session: ResolvedWebSession,
  ) => {
    const { providers, loginMethods: methods } = deps;
    if (!providers || !methods) throw providerOff();
    const { userId, sessionId } = session;
    const refusal = await storageMapped(() =>
      methods.linkProofRefusal({ userId, proof }),
    );
    if (refusal) throw reauthRefused(deps.logger, session, refusal);
    const flow = await providerStep(deps.logger, providerId, () =>
      providers.startLink({ providerId, userId, sessionId, proof }),
    );
    setLoginFlowCookie(context, flow.cookieValue);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, providerLoginCallbackResponseSchema, {
      outcome: "link_started",
      provider_id: providerId,
      authorization_url: flow.authorizationUrl,
    });
  };

  /**
   * The end of a `reauth` flow: what it was started for is done here, in the
   * same request, so no proof is kept to be used later. Only a link goes on
   * from here, to its own provider.
   */
  const reauthenticated = async (
    context: Context,
    answer: Answer & {
      action: ReauthAction;
      confirmationId: string;
      timed: boolean;
    },
    session: ResolvedWebSession,
  ) => {
    const { identity, action, confirmationId, timed } = answer;
    const requestId = context.get("requestId");
    const caller = callerOf(session, requestId);
    // Asked again: the power may have gone while they signed in.
    await storageMapped(() =>
      requireReauthActionPermitted(
        deps.authorization,
        caller,
        session.workspaceId,
        action,
      ),
    );
    const proof = {
      kind: "provider" as const,
      sessionId: session.sessionId,
      issuer: identity.issuer,
      subject: identity.subject,
      confirmationId,
    };
    if (action.kind === "link_login_method") {
      return startProvenLink(
        context,
        action.provider_id,
        { ...proof, timed },
        session,
      );
    }
    await runReauthAction(deps, {
      who: session,
      caller,
      action,
      proof,
      requestId,
    });
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, providerLoginCallbackResponseSchema, {
      outcome: "reauthenticated",
      action,
    });
  };

  /** The end of a `login` flow: the first-entry rules decide. */
  const signIn = async (context: Context, answer: Answer) => {
    const { provider, identity, admission } = answer;
    const token = generateWebSessionToken();
    const newLoginMethodId = randomUUID();
    const result = await storageMapped(() =>
      deps.identity.signInWithExternalIdentity({
        kind: "oidc",
        provider: {
          id: provider.id,
          configRevision: provider.configRevision,
        },
        issuer: identity.issuer,
        subject: identity.subject,
        email: identity.email,
        displayName: displayNameFor(identity),
        jitRole: admission.jitRole,
        ownsEmail: admission.ownsEmail,
        newUserId: randomUUID(),
        newLoginMethodId,
        receiptId: randomUUID(),
        requestId: context.get("requestId"),
        session: webSessionInput(context, token),
      }),
    );
    if (result.outcome === "provider_off") {
      deps.logger?.warn("Provider sign-in refused", {
        provider_id: provider.id,
        kind: "not_found",
        reason: "provider_off_at_sign_in",
      });
      throw providerOff();
    }
    if (result.outcome === "link_required") {
      deps.logger?.info("Provider sign-in needs linking to an account", {
        provider_id: provider.id,
      });
      throw linkRequired();
    }
    if (result.outcome === "rejected") {
      deps.logger?.warn("Provider sign-in refused", {
        provider_id: provider.id,
        kind: "rejected",
        reason: "no_rule_admits",
      });
      throw new SessionServiceError("UNAUTHORIZED", PROVIDER_REJECTED);
    }
    if (result.via === "verified_email") {
      linkedByEmail(provider.id, result.userId, newLoginMethodId);
    }
    deps.logger?.info("Provider sign-in", {
      provider_id: provider.id,
      user_id: result.userId,
      workspace_id: result.workspaceId,
      via: result.via,
    });
    setWebSessionCookie(context, token, result.expiresAt);
    await updateProfile(context, identity, result);
    return jsonWithSchema(context, providerLoginCallbackResponseSchema, {
      outcome: "signed_in",
      user_id: result.userId,
      workspace_id: result.workspaceId,
      role: result.role,
      scopes: [...scopesForRole(result.role)],
      expires_at: result.expiresAt.toISOString(),
    });
  };
}

function displayNameFor(identity: {
  name: string | null;
  email: string | null;
  subject: string;
}) {
  const name = clampDisplayName(identity.name ?? "");
  if (name) return name;
  const { email } = identity;
  return clampDisplayName(
    email ? email.slice(0, email.indexOf("@")) : identity.subject,
  );
}

/** Mounted inside the auth middleware. */
export function registerAuthRoutes(router: ApiRouter, deps: AuthRouteDeps) {
  registerLoginSessionRoutes(router, deps.identity);
  registerViewMarkRoutes(router, deps.identity);
  registerMemberPhotoRoute(router, deps.profiles);
  apiRoute(router, "logout", async (context) => {
    const principal = context.get("principal");
    const cookie = webSessionCookie(context);
    if (principal.kind !== "user" || !cookie) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Logout applies to a session cookie only",
      );
    }
    await storageMapped(() =>
      deps.identity.revokeWebSession(hashWebSessionToken(cookie)),
    );
    clearWebSessionCookie(context);
    return context.body(null, 204);
  });

  apiRoute(router, "updateAuthMe", async (context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    if (principal.kind !== "user" || !session) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "A user's settings change from their own session only",
      );
    }
    const { display_name: displayName, locale } = await parseJsonBody(
      context,
      updateAuthMeRequestSchema,
    );
    if (displayName !== undefined) {
      const renamed = await storageMapped(async () =>
        deps.profiles?.renameSelf({
          userId: session.userId,
          workspaceId: session.workspaceId,
          displayName,
          receiptId: randomUUID(),
          requestId: context.get("requestId"),
        }),
      );
      // Suspended or removed after this request was let in.
      if (renamed?.outcome !== "saved") {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a member of the workspace can change their name",
        );
      }
    }
    if (locale !== undefined) {
      await storageMapped(() =>
        deps.identity.setUserLocale(session.userId, locale),
      );
    }
    return context.body(null, 204);
  });

  /**
   * A person's ways to sign in are theirs to see and change, signed in, and
   * so is proving themselves with one.
   */
  const ownSession = (context: Context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    if (principal.kind !== "user" || !session) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "A user's ways to sign in change from their own session only",
      );
    }
    return session;
  };
  const sessionIsFresh = (
    methods: Pick<LoginMethodStore, "sessionIsFresh">,
    session: { sessionId: string; userId: string },
  ) =>
    storageMapped(() =>
      methods.sessionIsFresh({
        sessionId: session.sessionId,
        userId: session.userId,
        maxAgeMs: LINK_SESSION_MAX_AGE_MS,
      }),
    );
  const sessionTooOld = () =>
    new SessionServiceError(
      "FORBIDDEN",
      `Sign in again: ways to sign in change within ${LOGIN_LINK_SESSION_MAX_AGE_MINUTES} minutes of signing in`,
      undefined,
      { reason_code: "session_too_old" },
    );
  // A session left open adds no way in and takes none away: sign in first.
  const requireFreshSession = async (
    methods: Pick<LoginMethodStore, "sessionIsFresh">,
    session: { sessionId: string; userId: string },
  ) => {
    if (!(await sessionIsFresh(methods, session))) throw sessionTooOld();
  };

  apiRoute(router, "listMyLoginMethods", async (context) => {
    const session = ownSession(context);
    const methods = deps.loginMethods;
    if (!methods) throw providerOff();
    const [mine, fresh] = await Promise.all([
      storageMapped(() => methods.list(session.userId, session.sessionId)),
      sessionIsFresh(methods, session),
    ]);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, listMyLoginMethodsResponseSchema, {
      methods: mine.methods.map((method) => ({
        id: method.id,
        kind: method.kind,
        provider: method.provider && {
          id: method.provider.id,
          display_name: method.provider.displayName,
          enabled: method.provider.enabled,
        },
        issuer: method.issuer,
        email_at_link: method.emailAtLink,
        created_at: method.createdAt.toISOString(),
        last_login_at: method.lastLoginAt?.toISOString() ?? null,
        usable: method.usable,
        confirmed: method.confirmed,
        current: method.current,
        photo_source: method.photoSource,
      })),
      linkable: mine.linkable.map((provider) => ({
        id: provider.id,
        display_name: provider.displayName,
      })),
      can_change: fresh,
    });
  });

  apiRoute(router, "startMyLoginMethodLink", async (context) => {
    const session = ownSession(context);
    const { provider_id: id } = requireParams(
      context,
      linkMyLoginMethodParamsSchema,
    );
    const providers = deps.providers;
    const methods = deps.loginMethods;
    if (!providers || !methods) throw providerOff();
    await requireFreshSession(methods, session);
    const body = await parseJsonBody(
      context,
      startMyLoginMethodLinkRequestSchema,
    );
    await reauthenticate(
      {
        passwords: deps.passwords,
        identity: deps.identity,
        logger: deps.logger,
      },
      session,
      body.current_password,
      deps.passwords.clientOf(context),
    );
    const flow = await providerStep(deps.logger, id, () =>
      providers.startLink({
        providerId: id,
        userId: session.userId,
        sessionId: session.sessionId,
        proof: { kind: "password_entered" },
      }),
    );
    setLoginFlowCookie(context, flow.cookieValue);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, startProviderLoginResponseSchema, {
      authorization_url: flow.authorizationUrl,
    });
  });

  apiRoute(router, "unlinkMyLoginMethod", async (context) => {
    const session = ownSession(context);
    const { id } = requireParams(context, myLoginMethodParamsSchema);
    const methods = deps.loginMethods;
    if (!methods) throw providerOff();
    await requireFreshSession(methods, session);
    const receiptId = randomUUID();
    const result = await storageMapped(() =>
      methods.unlink({
        userId: session.userId,
        sessionId: session.sessionId,
        maxAgeMs: LINK_SESSION_MAX_AGE_MS,
        loginMethodId: id,
        workspaceId: session.workspaceId,
        receiptId,
        requestId: context.get("requestId"),
      }),
    );
    if (result.outcome === "session_gone") {
      // Ended between this request's authentication and its turn.
      throw new SessionServiceError("UNAUTHORIZED", "Sign in again");
    }
    // Fresh when asked, and past the age by the time its turn came.
    if (result.outcome === "session_too_old") throw sessionTooOld();
    if (result.outcome === "not_found") {
      throw new SessionServiceError("NOT_FOUND", "No such way to sign in");
    }
    if (result.outcome === "method_unconfirmed") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "You signed in with a way that was connected without being confirmed, which removes no other; sign in with another way first",
        undefined,
        { reason_code: "method_unconfirmed" },
      );
    }
    if (result.outcome === "last_method") {
      throw new SessionServiceError(
        "REVISION_CONFLICT",
        "This is the only way you can sign in; connect another first",
        undefined,
        { reason_code: "last_login_method" },
      );
    }
    if (result.outcome === "emergency_admin") {
      throw new SessionServiceError(
        "REVISION_CONFLICT",
        "The emergency admin keeps their password; name another admin first",
        undefined,
        { reason_code: "emergency_admin" },
      );
    }
    deps.logger?.info("Login method unlinked", {
      user_id: session.userId,
      login_method_id: id,
      sessions_revoked: result.sessionsRevoked,
    });
    return jsonWithSchema(context, unlinkMyLoginMethodResponseSchema, {
      sessions_revoked: result.sessionsRevoked,
      receipt_id: receiptId,
    });
  });

  apiRoute(router, "transferPrimaryOwner", async (context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    const params = requireParams(context, workspaceParamsSchema);
    // The route already takes a signed-in person alone: this narrows the types.
    if (!session || !deps.authorization) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "The primary owner role is transferred from its holder's session",
      );
    }
    if (principal.workspace_id !== params.id) {
      throw NOT_FOUND();
    }
    await requirePermitted(
      deps.authorization,
      context.get("caller"),
      "primary_owner.transfer",
      { kind: "workspace", id: params.id },
    );
    const body = await parseJsonBody(
      context,
      transferPrimaryOwnerRequestSchema,
    );
    const passwordHash = await reauthenticate(
      {
        passwords: deps.passwords,
        identity: deps.identity,
        logger: deps.logger,
      },
      { userId: principal.id, email: session.email },
      body.current_password,
      deps.passwords.clientOf(context),
    );
    await runReauthAction(deps, {
      who: { userId: principal.id, workspaceId: params.id },
      caller: context.get("caller"),
      action: { kind: "transfer_primary_owner", user_id: body.user_id },
      proof: { kind: "password", passwordHash },
      requestId: context.get("requestId"),
    });
    return context.body(null, 204);
  });

  apiRoute(router, "scheduleConversationDeletion", async (context) => {
    const session = ownSession(context);
    const caller = context.get("caller");
    const { id } = requireParams(context, conversationDeletionParamsSchema);
    const { current_password, ...deletion } = await parseJsonBody(
      context,
      scheduleConversationDeletionRequestSchema,
    );
    const action = {
      kind: "delete_conversation",
      hidden_id: id,
      ...deletion,
    } as const;
    await storageMapped(() =>
      requireReauthActionPermitted(
        deps.authorization,
        caller,
        session.workspaceId,
        action,
      ),
    );
    const passwordHash = await reauthenticate(
      deps,
      session,
      current_password,
      deps.passwords.clientOf(context),
    );
    await runReauthAction(deps, {
      who: session,
      caller,
      action,
      proof: { kind: "password", passwordHash },
      requestId: context.get("requestId"),
    });
    return context.body(null, 204);
  });

  registerReauthRoute(router, deps, ownSession, requireFreshSession);

  apiRoute(router, "issuePasswordReset", async (context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    const params = requireParams(context, memberParamsSchema);
    if (principal.kind !== "user" || !session) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Password reset links are issued from an admin's session",
      );
    }
    if (principal.workspace_id !== params.id) {
      throw NOT_FOUND();
    }
    const denial = passwordResetIssueDenial(
      { userId: principal.id, role: principal.role },
      params.userId,
    );
    if (denial === "admin_required") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin can issue a password reset link",
      );
    }
    if (denial === "self_protected") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "An admin cannot issue a password reset link for themselves",
      );
    }
    const body = await parseJsonBody(context, issuePasswordResetRequestSchema);
    const issuerPasswordHash = await reauthenticate(
      {
        passwords: deps.passwords,
        identity: deps.identity,
        logger: deps.logger,
      },
      { userId: principal.id, email: session.email },
      body.current_password,
      deps.passwords.clientOf(context),
    );
    const token = generatePasswordResetToken();
    const issued = await storageMapped(() =>
      deps.identity.issuePasswordReset({
        id: randomUUID(),
        workspaceId: params.id,
        userId: params.userId,
        issuedBy: principal.id,
        issuerPasswordHash,
        tokenHash: hashWebSessionToken(token),
        ttlMs: PASSWORD_RESET_TTL_MS,
        receiptId: randomUUID(),
        requestId: context.get("requestId"),
      }),
    );
    switch (issued.outcome) {
      case "issued":
        break;
      case "not_found":
        throw NOT_FOUND();
      case "issuer_changed":
        // A reset or a disable landed on the issuer after the check; either
        // one also ends this session.
        throw new SessionServiceError(
          "UNAUTHORIZED",
          "Session is no longer valid",
        );
      case "admin_elsewhere":
        throw new SessionServiceError(
          "FORBIDDEN",
          "The member administers another workspace; only that workspace can reset them",
        );
      case "primary_owner":
        throw PRIMARY_OWNER();
      case "password_closed":
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "Password sign-in is closed to this member",
          undefined,
          { reason_code: "password_login_closed" },
        );
    }
    deps.logger?.info("Password reset link issued", {
      user_id: params.userId,
      workspace_id: params.id,
      issued_by: principal.id,
    });
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(
      context,
      issuePasswordResetResponseSchema,
      {
        user_id: params.userId,
        token,
        expires_at: issued.expiresAt.toISOString(),
      },
      201,
    );
  });

  apiRoute(router, "getAuthMe", async (context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    const { workspaceId: ownerId, userId } = context.get("caller").actor ?? {};
    const reader = deps.permissionReader;
    const sources =
      reader && ownerId && userId
        ? await storageMapped(() => reader.sources(ownerId, userId))
        : [];
    const scopes = principal.scopes.filter((scope) => {
      if (scope === "sessions:write")
        return permissionEffect("session.submit", sources) !== "deny";
      if (scope === "sessions:control")
        return permissionEffect("session.control", sources) !== "deny";
      return true;
    });
    if (principal.kind === "user" && session) {
      const workspace = await storageMapped(() =>
        deps.identity.findWorkspace(session.workspaceId),
      );
      if (!workspace) {
        // The membership row references a workspace that is gone; treat the
        // session as no longer valid rather than answer half an identity.
        throw new SessionServiceError(
          "UNAUTHORIZED",
          "Session is no longer valid",
        );
      }
      const primaryOwner = workspace.primaryOwnerUserId === session.userId;
      const restricted = [...ASSIGNABLE_ACTIONS].filter(
        (action) => permissionEffect(action, sources) === "deny",
      );
      const { given, ...notices } = await readPersonalNotices(
        deps,
        session,
        primaryOwner,
      );
      const photoVersion = await storageMapped(
        async () => (await deps.profiles?.photoVersion(session.userId)) ?? null,
      );
      const { subject } = context.get("caller");
      // The same: the reads it explains are each refused on their own.
      const slackAccount = await deps.authorization
        ?.slackAccountOf?.(subject)
        .catch((error: unknown) => {
          deps.logger?.warn("Linked Slack account not read", {
            error: messageOf(error),
          });
          return null;
        });
      return jsonWithSchema(context, authMeResponseSchema, {
        principal,
        user: {
          id: session.userId,
          email: session.email,
          display_name: session.displayName,
          ...photoUrlOf(session.userId, photoVersion),
          locale: session.locale,
          primary_owner: primaryOwner,
          ...notices,
          ...(given && {
            primary_owner_given: {
              at: given.at.toISOString(),
              to_name: given.toName,
              password: given.password,
            },
          }),
          login_session_id: session.sessionId as WebSessionId,
        },
        workspace: workspaceView(workspace),
        ...(principal.role === "admin" && {
          workspace_primary_owner:
            workspace.primaryOwnerUserId && workspace.primaryOwnerName
              ? {
                  user_id: workspace.primaryOwnerUserId,
                  display_name: workspace.primaryOwnerName,
                }
              : null,
        }),
        scopes,
        permissions: permissionsOf(principal.role, primaryOwner, sources),
        ...(restricted.length > 0 ? { restricted } : {}),
        session_defaults: {
          share_scope: session.newSessionShareScope ?? "workspace",
        },
        ...(slackAccount && { slack_account: slackAccount }),
      });
    }
    const workspaceId =
      principal.kind === "user" ? null : principal.workspace_id;
    const workspace =
      workspaceId === null
        ? null
        : await storageMapped(() => deps.identity.findWorkspace(workspaceId));
    if (workspaceId !== null && !workspace) {
      throw new SessionServiceError("UNAUTHORIZED", "Key is no longer valid");
    }
    return jsonWithSchema(context, authMeResponseSchema, {
      principal,
      user: null,
      workspace: workspace ? workspaceView(workspace) : null,
      scopes,
      permissions: [],
    });
  });
}
