import { randomUUID } from "node:crypto";
import type {
  LoginProviderTestEntry,
  LoginProviderTestResult,
  ReauthAction,
} from "@werft-ai/contracts";
import {
  LOGIN_FLOW_COOKIE_NAME,
  LOGIN_FLOW_TTL_MINUTES,
  REAUTH_REASONS,
} from "@werft-ai/contracts";
import {
  accountIdOf,
  type LoginProvider,
  type LoginProviderAdminStore,
  type LoginProviderEntryPreview,
  type LoginProviderStore,
} from "@werft-ai/platform";
import { type Admission, admit, ownsAddress } from "./oidc/admission.ts";
import {
  createFlowSealer,
  type FlowPurpose,
  type LinkStart,
  type LoginFlow,
} from "./oidc/flow-cookie.ts";
import {
  authorizationParams,
  endpointProblem,
  finishFlow,
  type NetworkPolicy,
  type OidcClient,
  type OidcEndpoints,
  type OidcIdentity,
  OidcRejectedError,
  OidcUnavailableError,
  type ProviderRequest,
  reauthParams,
  startFlow,
  tokenIssuers,
} from "./oidc/index.ts";
import { sameString } from "./same-string.ts";

const FLOW_TTL_MS = LOGIN_FLOW_TTL_MINUTES * 60 * 1000;
// How far two clocks that should agree may be apart: this one and the
// replica's that sealed the flow cookie, or two of one provider's.
const CLOCK_SKEW_MS = 60 * 1000;
// A token's times are whole seconds, so two of them are off by less than one.
const CLAIM_PRECISION_MS = 1000;

/**
 * Why a provider sign-in did not go through. `reason` is for the server
 * log; a response says no more than the kind, but for `unproven` and
 * `forbidden`.
 */
export class ProviderLoginError extends Error {
  constructor(
    /**
     * `not_found`: no such provider, or it is off. `rejected`: the flow or
     * the provider's answer does not prove who is signing in. `forbidden`:
     * proven, and outside the allowed domains. `unavailable`: the provider
     * or this installation's settings cannot serve a sign-in now.
     * `unproven`: the provider says who it is and not that they signed in
     * just now.
     */
    readonly kind:
      | "not_found"
      | "rejected"
      | "forbidden"
      | "unavailable"
      | "unproven",
    readonly reason: string,
  ) {
    super(`provider sign-in ${kind}: ${reason}`);
    this.name = "ProviderLoginError";
  }
}

/**
 * What a real sign-in by the account that passed a test would end in, read
 * without making anything.
 */
function entryOf(
  admission: Admission | null,
  known: LoginProviderEntryPreview,
): LoginProviderTestEntry {
  if (admission === null) return "domain_not_allowed";
  if (known === "linked") return "signs_in";
  if (known === "theirs") return "links";
  // Past a connection, only an address the provider vouches for decides
  // anything: without one no account is named, no invite found, nobody joins.
  if (known === "refused" || !admission.ownsEmail) return "refused";
  if (known === "linkable") return "links";
  if (known === "account_exists") return "link_required";
  return admission.jitRole !== null ? "joins" : "invite_only";
}

/**
 * Whether the provider's answer shows a sign-in made for this flow; false when
 * it does not say when the person signed in. One made before is refused:
 * whatever was asked of it, a provider may send the browser straight back on
 * the sign-in it still holds, and only `auth_time` tells the two apart.
 *
 * The provider wrote both `auth_time` and `iat` on its own clock, so how far
 * apart they are is held against how long the flow took on this one, and the
 * two clocks never have to agree. `iat` is no later than `now`, so a sign-in
 * made after the flow started always passes.
 */
function showsSignInDuring(
  flow: { startedAt: number },
  claims: Record<string, unknown>,
  now: number,
): boolean {
  const { auth_time: authTime, iat } = claims;
  if (typeof authTime !== "number" || typeof iat !== "number") {
    return false;
  }
  const beforeToken = (iat - authTime) * 1000;
  if (
    beforeToken > now - flow.startedAt + CLAIM_PRECISION_MS ||
    beforeToken < -CLOCK_SKEW_MS
  ) {
    throw new ProviderLoginError("unproven", REAUTH_REASONS.loginTimeStale);
  }
  return true;
}

export type ProviderLoginDeps = {
  providers: LoginProviderStore;
  /** The owners' side of the providers; without it no test sign-in runs. */
  admin?: Pick<
    LoginProviderAdminStore,
    "findForTest" | "recordTest" | "previewEntry"
  >;
  /** The console's origin; every redirect URI is built on it. */
  consoleOrigin: string | null;
  /** 32 bytes kept for sealing flow cookies. */
  flowKey: Buffer;
  now?: () => number;
  request?: ProviderRequest;
};

export type ProviderLogin = ReturnType<typeof createProviderLogin>;

/** The redirect URI a provider is registered with: one per provider. */
export function providerRedirectUri(
  consoleOrigin: string,
  providerId: string,
): string {
  return `${new URL(consoleOrigin).origin}/auth/callback/${providerId}`;
}

/**
 * Plain http reaches a provider only on loopback, and only when the
 * console itself is on loopback: a local stack with a stand-in provider.
 */
export function networkPolicyFor(consoleOrigin: string): NetworkPolicy {
  const host = new URL(consoleOrigin).hostname;
  return {
    plainHttp: ["localhost", "127.0.0.1", "[::1]"].includes(host)
      ? "loopback"
      : "refuse",
  };
}

async function asLoginError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OidcRejectedError) {
      throw new ProviderLoginError("rejected", error.reason);
    }
    if (error instanceof OidcUnavailableError) {
      throw new ProviderLoginError("unavailable", error.kind);
    }
    throw error;
  }
}

/**
 * Sign-in with the providers stored as settings. Every request reads its
 * provider row again: nothing about a provider is kept in this process.
 */
export function createProviderLogin(deps: ProviderLoginDeps) {
  const now = deps.now ?? Date.now;
  const sealer = createFlowSealer(deps.flowKey, LOGIN_FLOW_COOKIE_NAME);

  /** Everything a request to this provider needs, or why it cannot be made. */
  const connectionOf = (found: {
    provider: LoginProvider;
    clientSecret: string | null;
  }) => {
    const { provider, clientSecret } = found;
    if (deps.consoleOrigin === null) {
      throw new ProviderLoginError("unavailable", "console_origin_unset");
    }
    if (provider.clientId === null || clientSecret === null) {
      throw new ProviderLoginError("unavailable", "client_not_configured");
    }
    const client: OidcClient = {
      clientId: provider.clientId,
      clientSecret,
      tokenAuthMethod: provider.tokenAuthMethod,
      redirectUri: providerRedirectUri(deps.consoleOrigin, provider.id),
    };
    const endpoints: OidcEndpoints = {
      issuer: provider.issuer,
      authorizationEndpoint: provider.authorizationEndpoint,
      tokenEndpoint: provider.tokenEndpoint,
      jwksUri: provider.jwksUri,
      userinfoEndpoint: provider.userinfoEndpoint,
      signingAlgs: provider.signingAlgs,
      tokenAuthMethods: [provider.tokenAuthMethod],
      issParameterRequired: provider.issParameterRequired,
      // Not read by a sign-in: PKCE is always sent.
      pkceAdvertised: true,
    };
    return { client, endpoints, policy: networkPolicyFor(deps.consoleOrigin) };
  };

  type Started = {
    authorizationUrl: string;
    /** Goes into the flow cookie; never logged. */
    cookieValue: string;
  };

  /** The authorization request of a flow, and the cookie that binds it. */
  const begin = (
    found: { provider: LoginProvider; clientSecret: string | null },
    bound: Pick<LoginFlow, "purpose" | "test" | "invite" | "link" | "reauth">,
  ): Started => {
    const { client, endpoints, policy } = connectionOf(found);
    // The browser is sent here, so the same rule as the server's requests.
    if (endpointProblem(endpoints.authorizationEndpoint, policy) !== null) {
      throw new ProviderLoginError(
        "unavailable",
        "authorization_endpoint_not_allowed",
      );
    }
    const flow = startFlow({
      endpoints,
      client,
      extraParams: {
        ...authorizationParams(
          found.provider.issuer,
          found.provider.allowedDomains,
        ),
        ...(bound.purpose === "reauth"
          ? reauthParams(found.provider.issuer)
          : {}),
      },
    });
    return {
      authorizationUrl: flow.authorizationUrl,
      cookieValue: sealer.seal({
        ...bound,
        providerId: found.provider.id,
        configRevision: found.provider.configRevision,
        state: flow.state,
        nonce: flow.nonce,
        verifier: flow.verifier,
        startedAt: now(),
      }),
    };
  };

  type CallbackInput = {
    cookieValue: string | undefined;
    /** From the path the provider sent the browser back to. */
    providerId: string;
    code: string;
    state: string;
    /** `iss` of the authorization response, when there was one. */
    responseIssuer: string | undefined;
  };

  /** The flow the callback belongs to. */
  const flowOf = (input: CallbackInput, purpose: FlowPurpose): LoginFlow => {
    const flow = sealer.open(input.cookieValue);
    if (flow === null) {
      throw new ProviderLoginError("rejected", "flow_missing");
    }
    if (!sameString(input.state, flow.state)) {
      throw new ProviderLoginError("rejected", "state_mismatch");
    }
    const age = now() - flow.startedAt;
    if (age > FLOW_TTL_MS || age < -CLOCK_SKEW_MS) {
      throw new ProviderLoginError("rejected", "flow_expired");
    }
    if (flow.providerId !== input.providerId) {
      throw new ProviderLoginError("rejected", "provider_mismatch");
    }
    if (flow.purpose !== purpose) {
      throw new ProviderLoginError("rejected", "flow_purpose");
    }
    return flow;
  };

  /** A provider that is on, to start a flow that ends in a way to sign in. */
  const enabledProvider = async (providerId: string) => {
    const found = await deps.providers.findForSignIn(providerId);
    if (!found?.provider.enabled) {
      throw new ProviderLoginError("not_found", "provider_off");
    }
    return found;
  };

  /**
   * What the provider answers to a flow that ends in a way to sign in:
   * who it is, and how the provider's rules take them. The same checks
   * whatever the flow is for, the allowed domains included: a link or an
   * invite's sign-up the provider's rules would then refuse at every
   * sign-in is not made. Throws ProviderLoginError.
   */
  const answerOf = async (
    input: CallbackInput,
    flow: LoginFlow,
  ): Promise<{
    provider: LoginProvider;
    identity: OidcIdentity;
    admission: Admission;
  }> => {
    const found = await enabledProvider(flow.providerId);
    const { provider } = found;
    if (provider.configRevision !== flow.configRevision) {
      throw new ProviderLoginError("rejected", "config_changed");
    }
    const { client, endpoints, policy } = connectionOf(found);
    const identity = await asLoginError(() =>
      finishFlow({
        endpoints,
        client,
        issuers: tokenIssuers(provider.issuer),
        code: input.code,
        ...(input.responseIssuer === undefined
          ? {}
          : { responseIssuer: input.responseIssuer }),
        nonce: flow.nonce,
        verifier: flow.verifier,
        requireVerifiedEmail: provider.requireVerifiedEmail,
        policy,
        now,
        ...(deps.request ? { request: deps.request } : {}),
      }),
    );
    const admission = admit(provider, identity);
    if (admission === null) {
      throw new ProviderLoginError(
        "forbidden",
        REAUTH_REASONS.domainNotAllowed,
      );
    }
    return { provider, identity, admission };
  };

  return {
    /** The sign-in buttons: the providers that are on. */
    buttons: () => deps.providers.listEnabled(),

    /** Throws ProviderLoginError. */
    async start(providerId: string): Promise<Started> {
      return begin(await enabledProvider(providerId), { purpose: "login" });
    },

    /**
     * A sign-up by invite: the flow is bound to that one invite, which the
     * caller found live by its token. Throws ProviderLoginError.
     */
    async startInvite(input: {
      providerId: string;
      inviteId: string;
    }): Promise<Started> {
      return begin(await enabledProvider(input.providerId), {
        purpose: "invite",
        invite: { inviteId: input.inviteId },
      });
    },

    /**
     * A signed-in person linking one more way to sign in: the flow is bound
     * to them, to the session they start it from, which the caller found
     * recent enough, and to what they proved themselves with. Throws
     * ProviderLoginError.
     */
    async startLink({
      providerId,
      ...link
    }: { providerId: string } & LinkStart): Promise<Started> {
      return begin(await enabledProvider(providerId), {
        purpose: "link",
        link,
      });
    },

    /**
     * The callback of an `invite` flow, up to who is signing up and which
     * invite the flow was started with. The caller still redeems the
     * invite, under its lock. Throws ProviderLoginError.
     */
    async finishInvite(input: CallbackInput) {
      const flow = flowOf(input, "invite");
      if (flow.invite === undefined) {
        throw new ProviderLoginError("rejected", "flow_invite");
      }
      return {
        ...(await answerOf(input, flow)),
        inviteId: flow.invite.inviteId,
      };
    },

    /**
     * The callback of a `link` flow, up to which external account is to be
     * linked and what the person proved themselves with before they left.
     * Only the session the link was started from ends it, and that is
     * settled before the provider is asked anything. Throws
     * ProviderLoginError.
     */
    async finishLink(
      input: CallbackInput & {
        /** The live session of this request, when there is one. */
        session: { userId: string; sessionId: string } | null;
      },
    ) {
      const flow = flowOf(input, "link");
      if (
        flow.link === undefined ||
        input.session === null ||
        input.session.userId !== flow.link.userId ||
        input.session.sessionId !== flow.link.sessionId
      ) {
        throw new ProviderLoginError("rejected", "link_session");
      }
      const { proof } = flow.link;
      return { ...(await answerOf(input, flow)), proof };
    },

    /**
     * A signed-in person signing in again at their provider to do one thing
     * a session alone may not. The caller found that they may do it and
     * which provider their session came from. Throws ProviderLoginError.
     */
    async startReauth(input: {
      providerId: string;
      userId: string;
      sessionId: string;
      action: ReauthAction;
      passwordHash?: string;
    }): Promise<Started> {
      return begin(await enabledProvider(input.providerId), {
        purpose: "reauth",
        reauth: {
          userId: input.userId,
          sessionId: input.sessionId,
          action: input.action,
          ...(input.passwordHash && { passwordHash: input.passwordHash }),
          confirmationId: randomUUID(),
        },
      });
    },

    /**
     * The callback of a `reauth` flow, up to which account just signed in
     * again and what for. The caller's transaction still has to find that
     * account is the session's own. `timed` is false when the provider did
     * not say when they signed in, which only a link goes on without. Throws
     * ProviderLoginError.
     */
    async finishReauth(
      input: CallbackInput & {
        /** The live session of this request, when there is one. */
        session: { userId: string; sessionId: string } | null;
      },
    ) {
      const flow = flowOf(input, "reauth");
      if (
        flow.reauth === undefined ||
        input.session?.userId !== flow.reauth.userId ||
        input.session.sessionId !== flow.reauth.sessionId
      ) {
        throw new ProviderLoginError("rejected", "reauth_session");
      }
      const answer = await answerOf(input, flow);
      const { action, passwordHash, confirmationId } = flow.reauth;
      const timed = showsSignInDuring(flow, answer.identity.claims, now());
      if (!timed && action.kind !== "link_login_method") {
        throw new ProviderLoginError(
          "unproven",
          REAUTH_REASONS.loginTimeMissing,
        );
      }
      return { ...answer, action, passwordHash, confirmationId, timed };
    },

    /**
     * What the flow in this cookie is for, so the callback knows which end
     * to run; null when the cookie does not open. Nothing is decided here.
     */
    purposeOf(cookieValue: string | undefined): FlowPurpose | null {
      return sealer.open(cookieValue)?.purpose ?? null;
    },

    /**
     * An owner's test sign-in: the same flow as a sign-in, on a provider
     * that may be off, ending in no account and no session. Throws
     * ProviderLoginError.
     */
    async startTest(input: {
      providerId: string;
      /** The owner and the session the test is started from. */
      userId: string;
      sessionId: string;
    }): Promise<Started> {
      const found = await deps.admin?.findForTest(input.providerId);
      if (!found) {
        throw new ProviderLoginError("not_found", "provider_missing");
      }
      if (found.secretId === null || found.secretVersion === null) {
        throw new ProviderLoginError("unavailable", "client_not_configured");
      }
      return begin(found, {
        purpose: "test",
        test: {
          userId: input.userId,
          sessionId: input.sessionId,
          secretSlot: found.slot,
          secretId: found.secretId,
          secretVersion: found.secretVersion,
        },
      });
    },

    /**
     * The callback of a `test` flow. Runs every check a sign-in runs and
     * says what the provider answered; a pass is written down only if the
     * settings and the secret are still the ones the test started with.
     * Throws ProviderLoginError for a flow that is not this owner's test, or
     * one whose owner lost the power before the pass was written down.
     */
    async finishTest(
      input: CallbackInput & {
        /** The session of this request, when it may manage the installation's settings. */
        owner: {
          userId: string;
          sessionId: string;
          workspaceId: string;
        } | null;
        receiptId: string;
        requestId: string;
      },
    ): Promise<{ providerId: string; test: LoginProviderTestResult }> {
      const flow = flowOf(input, "test");
      if (
        input.owner === null ||
        flow.test === undefined ||
        input.owner.userId !== flow.test.userId ||
        input.owner.sessionId !== flow.test.sessionId
      ) {
        throw new ProviderLoginError("rejected", "test_session");
      }
      const admin = deps.admin;
      const found = await admin?.findForTest(flow.providerId);
      if (!admin || !found) {
        throw new ProviderLoginError("not_found", "provider_missing");
      }
      const failed = (reason: string) => ({
        providerId: flow.providerId,
        test: { passed: false as const, reason },
      });
      const { provider } = found;
      if (
        provider.configRevision !== flow.configRevision ||
        found.slot !== flow.test.secretSlot ||
        found.secretId !== flow.test.secretId ||
        found.secretVersion !== flow.test.secretVersion ||
        found.clientSecret === null
      ) {
        return failed("config_changed");
      }
      let identity: OidcIdentity;
      try {
        const { client, endpoints, policy } = connectionOf(found);
        identity = await finishFlow({
          endpoints,
          client,
          issuers: tokenIssuers(provider.issuer),
          code: input.code,
          ...(input.responseIssuer === undefined
            ? {}
            : { responseIssuer: input.responseIssuer }),
          nonce: flow.nonce,
          verifier: flow.verifier,
          requireVerifiedEmail: provider.requireVerifiedEmail,
          policy,
          now,
          ...(deps.request ? { request: deps.request } : {}),
        });
      } catch (error) {
        // The owner setting the provider up is told why; a sign-in is not.
        if (error instanceof OidcRejectedError) return failed(error.reason);
        if (error instanceof OidcUnavailableError) {
          return failed(`provider_${error.kind}`);
        }
        if (error instanceof ProviderLoginError) return failed(error.reason);
        throw error;
      }
      const admission = admit(provider, identity);
      const known = await admin.previewEntry({
        issuer: identity.issuer,
        subject: identity.subject,
        accountId: accountIdOf(identity.issuer, identity.claims),
        email: identity.email,
      });
      const recorded = await admin.recordTest({
        id: provider.id,
        configRevision: flow.configRevision,
        slot: flow.test.secretSlot,
        clientSecret: found.clientSecret,
        sessionId: input.owner.sessionId,
        audit: {
          userId: input.owner.userId,
          workspaceId: input.owner.workspaceId,
          receiptId: input.receiptId,
          requestId: input.requestId,
        },
      });
      // The owner was demoted, offboarded or signed out while the provider
      // answered.
      if (recorded.outcome === "refused") {
        throw new ProviderLoginError("rejected", "test_session");
      }
      return {
        providerId: provider.id,
        test: {
          passed: true,
          recorded: recorded.outcome === "recorded",
          subject: identity.subject,
          email: identity.email,
          email_verified: identity.emailVerified,
          address_owned: ownsAddress(provider.issuer, identity),
          entry: entryOf(admission, known),
        },
      };
    },

    /**
     * The callback of a `login` flow, up to who signed in and how they may
     * come in. Throws ProviderLoginError. The caller still makes the
     * session, and that reads the provider row once more under a lock.
     */
    async finish(input: CallbackInput): Promise<{
      provider: LoginProvider;
      identity: OidcIdentity;
      admission: Admission;
    }> {
      return answerOf(input, flowOf(input, "login"));
    },
  };
}
