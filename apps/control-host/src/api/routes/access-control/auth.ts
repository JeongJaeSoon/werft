import { randomUUID } from "node:crypto";
import {
  type AuthorizationAction,
  authMeResponseSchema,
  bootstrapRequestSchema,
  bootstrapResponseSchema,
  clampDisplayName,
  issuePasswordResetRequestSchema,
  issuePasswordResetResponseSchema,
  LOGIN_FLOW_COOKIE_NAME,
  LOGIN_FLOW_TTL_MINUTES,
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
  PROVIDER_FLOW_ELSEWHERE,
  passwordResetRequestSchema,
  passwordResetResponseSchema,
  providerLoginCallbackRequestSchema,
  providerLoginCallbackResponseSchema,
  scopesForRole,
  setupLinkCheckRequestSchema,
  startProviderInviteRequestSchema,
  startProviderLoginResponseSchema,
  storedWorkspaceSettingsSchema,
  unlinkMyLoginMethodResponseSchema,
  updateAuthMeRequestSchema,
  type WebSessionId,
  type Workspace,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  BootstrapDoneError,
  callerFor,
  type IdentityStore,
  type IdentityWorkspace,
  type LoginMethodStore,
  type LoginSettingsStore,
  MANAGEMENT_ROLES,
  passwordResetIssueDenial,
  type ResolvedWebSession,
  SetupLinkEmailMismatchError,
  SetupLinkInvalidError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  ingestThenStopClock,
  isStorageUnavailable,
  jsonWithSchema,
  parseJsonBody,
  storageUnavailableError,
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
import type { PasswordChecks } from "../../password-checks.ts";
import {
  type ProviderLogin,
  ProviderLoginError,
} from "../../provider-login.ts";
import { rateLimited, requireParams } from "../errors.ts";
import { registerLoginSessionRoutes } from "./login-sessions.ts";
import { registerViewMarkRoutes } from "./view-marks.ts";

const flowCookie = {
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  path: "/",
} as const;

/** Binds the browser to the flow it just started, for as long as a flow lives. */
export function setLoginFlowCookie(context: Context, value: string): void {
  setCookie(context, LOGIN_FLOW_COOKIE_NAME, value, {
    ...flowCookie,
    maxAge: LOGIN_FLOW_TTL_MINUTES * 60,
  });
}

export interface AuthRouteDeps {
  identity: IdentityStore;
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
}

/**
 * Whether the policy lets this web session manage the installation's
 * settings now. The decision is recorded like any other.
 */
async function sessionManagesSettings(
  authorization: AuthorizationPolicy | undefined,
  session: ResolvedWebSession,
  requestId: string,
): Promise<boolean> {
  if (!authorization) return false;
  const caller = callerFor(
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
  const decision = await authorization.authorize({
    subject: caller.subject,
    action: "installation.settings.manage",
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

function invalidSetupLink(): ApiHttpError {
  return new ApiHttpError(
    401,
    "UNAUTHORIZED",
    "Setup link is unknown, expired or already used",
  );
}

async function storageMapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isStorageUnavailable(error)) {
      throw storageUnavailableError();
    }
    throw error;
  }
}

/** The workspace management actions a role holds, from the policy's own table. */
export function permissionsOf(role: WorkspaceRole): AuthorizationAction[] {
  return (
    Object.entries(MANAGEMENT_ROLES) as [
      AuthorizationAction,
      readonly WorkspaceRole[],
    ][]
  )
    .filter(([, roles]) => roles.includes(role))
    .map(([action]) => action);
}

/**
 * Whether a password is of no use to this user now (null: no such account):
 * passwords are closed and they are not the emergency admin. Read without a
 * lock, before the password decides anything, so that while passwords are
 * closed a right one and a wrong one take the same road. The transaction
 * that makes the session reads the settings again under its lock.
 */
export async function passwordClosedTo(
  settings: Pick<LoginSettingsStore, "read"> | undefined,
  userId: string | null,
): Promise<boolean> {
  if (!settings) return false;
  const { passwordLogin, emergencyAdmin } = await storageMapped(() =>
    settings.read(),
  );
  return (
    passwordLogin === "emergency_only" && emergencyAdmin?.userId !== userId
  );
}

/** Reads leniently: a settings key this build does not know is left out, not refused. */
export function workspaceView(row: IdentityWorkspace): Workspace {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    settings: storedWorkspaceSettingsSchema.parse(row.settings),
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
    logger: StructuredLogger | undefined;
  },
  who: { userId: string; email: string },
  password: string,
  client: ClientNetwork | null,
): Promise<string> {
  const {
    value: { found, verified },
    reservation,
  } = await deps.passwords.guess(who.email, client, async () => {
    const found = await storageMapped(() =>
      deps.identity.findUserForLogin(who.email),
    );
    const verified = await verifyPassword(
      password,
      found?.passwordHash ?? null,
    );
    return { found, verified };
  });
  if (
    !found ||
    found.id !== who.userId ||
    found.passwordHash === null ||
    !verified
  ) {
    deps.logger?.warn("Password check failed", { user_id: who.userId });
    throw new ApiHttpError(403, "FORBIDDEN", "Current password is incorrect");
  }
  await reservation.succeeded();
  return found.passwordHash;
}

/** Mounted outside the auth middleware (public allowlist). */
export function registerPublicAuthRoutes(
  router: ApiRouter,
  deps: AuthRouteDeps,
) {
  const { passwords } = deps;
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
    const live = await storageMapped(() =>
      deps.identity.setupLinkIsLive(hashWebSessionToken(body.setup_token)),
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
      !(await storageMapped(() => deps.identity.setupLinkIsLive(tokenHash)))
    ) {
      deps.logger?.warn("Bootstrap refused: setup link not live");
      throw invalidSetupLink();
    }
    const parsed = bootstrapRequestSchema.safeParse(raw);
    if (!parsed.success) {
      // The link stays live: a typo in the form is not a used install.
      throw new ApiHttpError(400, "BAD_REQUEST", "Request body is invalid");
    }
    const body = parsed.data;
    try {
      const passwordHash = await hashPassword(body.password);
      const { user, workspace, recovered } = await storageMapped(() =>
        deps.identity.bootstrap({
          userId: randomUUID(),
          email: normalizeEmail(body.email),
          passwordHash,
          displayName: body.display_name,
          workspaceId: randomUUID(),
          workspaceSlug: body.workspace_slug,
          workspaceName: body.workspace_name,
          setupTokenHash: tokenHash,
          receiptId: randomUUID(),
          requestId: context.get("requestId"),
          loginMethodId: randomUUID(),
        }),
      );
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
    } catch (error) {
      // The loser of two requests with one link: the winner made the admin.
      if (error instanceof BootstrapDoneError) {
        throw new ApiHttpError(409, "BOOTSTRAP_DONE", "Bootstrap already done");
      }
      // Expired, or replaced by a newer link, since the check above.
      if (error instanceof SetupLinkInvalidError) throw invalidSetupLink();
      // The link stays live: the operator issued it for one address.
      if (error instanceof SetupLinkEmailMismatchError) {
        throw new ApiHttpError(
          403,
          "FORBIDDEN",
          "This setup link was issued for another email address",
        );
      }
      throw error;
    }
  });

  apiRoute(router, "resetPassword", ingestThenStopClock, async (context) => {
    await passwords.admitTokenRequest(passwords.clientOf(context));
    const body = await parseJsonBody(context, passwordResetRequestSchema);
    const receiptId = randomUUID();
    const reset = await passwords.hashing(async () => {
      const passwordHash = await hashPassword(body.password);
      return storageMapped(() =>
        deps.identity.consumePasswordReset({
          tokenHash: hashWebSessionToken(body.token),
          passwordHash,
          receiptId,
          requestId: context.get("requestId"),
        }),
      );
    });
    if (!reset) {
      deps.logger?.warn("Password reset refused: link invalid or expired");
      throw new ApiHttpError(
        401,
        "UNAUTHORIZED",
        "Password reset link is invalid or has expired",
      );
    }
    if (reset.outcome === "withdrawn") {
      deps.logger?.warn("Password reset refused: link withdrawn");
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "This password reset link was withdrawn: whoever issued it can no longer reset this account. A new link has to come from an admin who may still issue one, or from the operator's recovery command.",
        false,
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
      throw new ApiHttpError(403, "FORBIDDEN", `Refused: ${violation}`);
    }
    const body = await parseJsonBody(context, loginRequestSchema);
    const email = normalizeEmail(body.email);
    const {
      value: { found, verified, live },
      reservation,
    } = await passwords.guess(email, passwords.clientOf(context), async () => {
      const found = await storageMapped(() =>
        deps.identity.findUserForLogin(email),
      );
      const closed = await passwordClosedTo(
        deps.loginSettings,
        found?.id ?? null,
      );
      // The hash is checked either way and, while passwords are closed to
      // this person, its answer dropped: right or wrong, the request does
      // the same work and ends the same way.
      const verified =
        (await verifyPassword(body.password, found?.passwordHash ?? null)) &&
        !closed;
      const live =
        verified && found
          ? await storageMapped(() =>
              deps.identity.findLiveMembership(found.id),
            )
          : null;
      return { found, verified, live };
    });
    if (!found || !verified || !live || found.passwordHash === null) {
      // A user with no live workspace fails like a wrong password; the guess
      // stays counted, so probing is bounded.
      deps.logger?.warn("Login failed", { has_user: found !== null });
      throw new ApiHttpError(401, "UNAUTHORIZED", INVALID_CREDENTIALS);
    }
    const user = found;
    const membership = live;
    const verifiedPasswordHash = found.passwordHash;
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
      throw new ApiHttpError(401, "UNAUTHORIZED", INVALID_CREDENTIALS);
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
        throw new ApiHttpError(403, "FORBIDDEN", `Refused: ${violation}`);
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
        throw new ApiHttpError(403, "FORBIDDEN", `Refused: ${violation}`);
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
          ? new ApiHttpError(409, "INVITE_USED", "This invite was already used")
          : new ApiHttpError(
              410,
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
      deleteCookie(context, LOGIN_FLOW_COOKIE_NAME, flowCookie);
      return ingestThenStopClock(context, next);
    },
    async (context) => {
      const violation = browserRequestViolation(context);
      if (violation) {
        throw new ApiHttpError(403, "FORBIDDEN", `Refused: ${violation}`);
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
      // A test and a link end only in the session they were started from.
      // Read ahead of the work slot: a storage outage here holds none.
      const sessionCookie =
        purpose === "test" || purpose === "link"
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
          sessionManagesSettings(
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
    new ApiHttpError(
      409,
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
    new ApiHttpError(
      409,
      "ALREADY_EXISTS",
      reason === "issuer_linked"
        ? "Another account of this provider is connected to you already"
        : "This provider account is connected to a user already",
      false,
      undefined,
      { reason_code: reason },
    );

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
        throw new ApiHttpError(401, "UNAUTHORIZED", PROVIDER_REJECTED);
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
    answer: Answer,
    session: { userId: string; sessionId: string; workspaceId: string },
  ) => {
    const { provider, identity, admission } = answer;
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
        workspaceId: session.workspaceId,
        newLoginMethodId: randomUUID(),
        receiptId: randomUUID(),
        requestId: context.get("requestId"),
      }),
    );
    switch (result.outcome) {
      case "provider_off":
        refusedAfterAnswer(provider.id, "provider_off_at_sign_in");
        throw providerOff();
      case "session_gone":
        refusedAfterAnswer(provider.id, "link_session_gone");
        throw new ApiHttpError(401, "UNAUTHORIZED", PROVIDER_REJECTED);
      case "already_linked":
        throw alreadyLinked("login_method_linked");
      case "issuer_linked":
        throw alreadyLinked("issuer_linked");
    }
    deps.logger?.info("Login method linked", {
      provider_id: provider.id,
      user_id: session.userId,
      login_method_id: result.loginMethodId,
    });
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, providerLoginCallbackResponseSchema, {
      outcome: "linked",
      provider_id: provider.id,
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
      throw new ApiHttpError(401, "UNAUTHORIZED", PROVIDER_REJECTED);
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

const PROVIDER_REJECTED = "Sign-in was not accepted";

const providerOff = () =>
  new ApiHttpError(404, "NOT_FOUND", "No such sign-in provider");

// A flow the browser did not bring back: no flow cookie that opens, or not
// the session a test was started from. Both are what a flow started on
// another origin than the redirect URI's ends in.
const FLOW_ELSEWHERE_REASONS = new Set(["flow_missing", "test_session"]);

/**
 * Runs a step of a provider flow. Why it was refused goes to the log only:
 * every other 401 reads the same, so a caller cannot tell which check failed.
 * A flow this browser did not bring back is said apart, so the console can
 * send the person to the address the flow belongs to.
 */
async function providerStep<T>(
  logger: StructuredLogger | undefined,
  providerId: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await storageMapped(work);
  } catch (error) {
    if (!(error instanceof ProviderLoginError)) throw error;
    logger?.warn("Provider sign-in refused", {
      provider_id: providerId,
      kind: error.kind,
      reason: error.reason,
    });
    if (error.kind === "not_found") throw providerOff();
    if (error.kind === "forbidden") {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "This account's domain is not allowed here",
      );
    }
    if (error.kind === "unavailable") {
      throw new ApiHttpError(
        503,
        "BACKEND_UNAVAILABLE",
        "Sign-in with this provider is unavailable, try again later",
        true,
      );
    }
    throw new ApiHttpError(
      401,
      "UNAUTHORIZED",
      PROVIDER_REJECTED,
      false,
      undefined,
      FLOW_ELSEWHERE_REASONS.has(error.reason)
        ? { reason_code: PROVIDER_FLOW_ELSEWHERE }
        : null,
    );
  }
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
  apiRoute(router, "logout", async (context) => {
    const principal = context.get("principal");
    const cookie = webSessionCookie(context);
    if (principal.kind !== "user" || !cookie) {
      throw new ApiHttpError(
        403,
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
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "A user's settings change from their own session only",
      );
    }
    const body = await parseJsonBody(context, updateAuthMeRequestSchema);
    await storageMapped(() =>
      deps.identity.setUserLocale(session.userId, body.locale),
    );
    return context.body(null, 204);
  });

  /** A person's ways to sign in are theirs to see and change, signed in. */
  const ownSession = (context: Context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    if (principal.kind !== "user" || !session) {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "A user's ways to sign in change from their own session only",
      );
    }
    return session;
  };
  const sessionIsFresh = (
    methods: LoginMethodStore,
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
    new ApiHttpError(
      403,
      "FORBIDDEN",
      `Sign in again: ways to sign in change within ${LOGIN_LINK_SESSION_MAX_AGE_MINUTES} minutes of signing in`,
      false,
      undefined,
      { reason_code: "session_too_old" },
    );
  // Whoever holds a session left open can neither add their own way in to
  // the account nor take one away: the person signs in again first.
  const requireFreshSession = async (
    methods: LoginMethodStore,
    session: { sessionId: string; userId: string },
  ) => {
    if (!(await sessionIsFresh(methods, session))) throw sessionTooOld();
  };

  apiRoute(router, "listMyLoginMethods", async (context) => {
    const session = ownSession(context);
    const methods = deps.loginMethods;
    if (!methods) throw providerOff();
    const [mine, fresh] = await Promise.all([
      storageMapped(() => methods.list(session.userId)),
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
    const flow = await providerStep(deps.logger, id, () =>
      providers.startLink({
        providerId: id,
        userId: session.userId,
        sessionId: session.sessionId,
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
      throw new ApiHttpError(401, "UNAUTHORIZED", "Sign in again");
    }
    // Fresh when asked, and past the age by the time its turn came.
    if (result.outcome === "session_too_old") throw sessionTooOld();
    if (result.outcome === "not_found") {
      throw new ApiHttpError(404, "NOT_FOUND", "No such way to sign in");
    }
    if (result.outcome === "last_method") {
      throw new ApiHttpError(
        409,
        "REVISION_CONFLICT",
        "This is the only way you can sign in; connect another first",
        false,
        undefined,
        { reason_code: "last_login_method" },
      );
    }
    if (result.outcome === "emergency_admin") {
      throw new ApiHttpError(
        409,
        "REVISION_CONFLICT",
        "The emergency admin keeps their password; name another admin first",
        false,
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

  apiRoute(router, "issuePasswordReset", async (context) => {
    const principal = context.get("principal");
    const session = context.get("webSession");
    const params = requireParams(context, memberParamsSchema);
    if (principal.kind !== "user" || !session) {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "Password reset links are issued from an admin's session",
      );
    }
    if (principal.workspace_id !== params.id) {
      throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
    }
    const denial = passwordResetIssueDenial(
      { userId: principal.id, role: principal.role },
      params.userId,
    );
    if (denial === "admin_required") {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "Only an admin can issue a password reset link",
      );
    }
    if (denial === "self_protected") {
      throw new ApiHttpError(
        403,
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
        throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
      case "issuer_changed":
        // A reset or a disable landed on the issuer after the check; either
        // one also ends this session.
        throw new ApiHttpError(
          401,
          "UNAUTHORIZED",
          "Session is no longer valid",
        );
      case "admin_elsewhere":
        throw new ApiHttpError(
          403,
          "FORBIDDEN",
          "The member administers another workspace; only that workspace can reset them",
        );
      case "password_closed":
        throw new ApiHttpError(
          409,
          "REVISION_CONFLICT",
          "Password sign-in is closed to this member",
          false,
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
    if (principal.kind === "user" && session) {
      const workspace = await storageMapped(() =>
        deps.identity.findWorkspace(session.workspaceId),
      );
      if (!workspace) {
        // The membership row references a workspace that is gone; treat the
        // session as no longer valid rather than answer half an identity.
        throw new ApiHttpError(
          401,
          "UNAUTHORIZED",
          "Session is no longer valid",
        );
      }
      return jsonWithSchema(context, authMeResponseSchema, {
        principal,
        user: {
          id: session.userId,
          email: session.email,
          display_name: session.displayName,
          locale: session.locale,
        },
        workspace: workspaceView(workspace),
        scopes: principal.scopes,
        permissions: permissionsOf(principal.role),
      });
    }
    const workspaceId =
      principal.kind === "user" ? null : principal.workspace_id;
    const workspace =
      workspaceId === null
        ? null
        : await storageMapped(() => deps.identity.findWorkspace(workspaceId));
    if (workspaceId !== null && !workspace) {
      throw new ApiHttpError(401, "UNAUTHORIZED", "Key is no longer valid");
    }
    return jsonWithSchema(context, authMeResponseSchema, {
      principal,
      user: null,
      workspace: workspace ? workspaceView(workspace) : null,
      scopes: principal.scopes,
      permissions: [],
    });
  });
}
