import {
  LOGIN_FLOW_COOKIE_NAME,
  LOGIN_FLOW_TTL_MINUTES,
  PROVIDER_ASK_OWNER,
  PROVIDER_FLOW_ELSEWHERE,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type LoginDirectoryStore,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { ProviderLoginError } from "../../provider-login.ts";
import { storageMapped } from "../errors.ts";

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

export function clearLoginFlowCookie(context: Context): void {
  deleteCookie(context, LOGIN_FLOW_COOKIE_NAME, flowCookie);
}

export const PROVIDER_REJECTED = "Sign-in was not accepted";

export const providerOff = () =>
  new SessionServiceError("NOT_FOUND", "No such sign-in provider");

/**
 * The answer to a sign-in whose address stays with somebody else's account:
 * an owner alone can settle it, so they are told and the person asks one.
 */
export async function addressHeld(
  deps: {
    logger?: StructuredLogger | undefined;
    directories?: Pick<LoginDirectoryStore, "addressHeld"> | undefined;
  },
  providerId: string,
  { issuer, email }: { issuer: string; email: string | null },
): Promise<SessionServiceError> {
  deps.logger?.info("Provider sign-in refused", {
    provider_id: providerId,
    kind: "rejected",
    reason: "address_held",
  });
  if (email !== null) {
    await deps.directories
      ?.addressHeld({ issuer, address: email })
      .catch((error: unknown) =>
        deps.logger?.warn("Owners not told of an address held", {
          provider_id: providerId,
          error,
        }),
      );
  }
  return new SessionServiceError(
    "UNAUTHORIZED",
    `${PROVIDER_REJECTED}; ask an owner of the workspace`,
    undefined,
    { reason_code: PROVIDER_ASK_OWNER },
  );
}

// A flow the browser did not bring back: no flow cookie that opens, or not
// the session a test was started from. Both are what a flow started on
// another origin than the redirect URI's ends in.
const FLOW_ELSEWHERE_REASONS = new Set(["flow_missing", "test_session"]);

/**
 * Runs a step of a provider flow. Why it was refused goes to the log only:
 * every other 401 reads the same, so a caller cannot tell which check failed.
 * Three are told apart. A flow this browser did not bring back, so the
 * console can send the person to the address the flow belongs to. Signing in
 * again that proved nothing: the person is signed in already, and what to do
 * next depends on it. And a proven account outside the allowed domains, which
 * the action a flow ends in must not take for its own refusal.
 */
export async function providerStep<T>(
  logger: StructuredLogger | undefined,
  providerId: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await storageMapped(work);
  } catch (error) {
    if (!(error instanceof ProviderLoginError)) throw error;
    // An IdP that did not answer is the installation's to look at.
    logger?.[error.kind === "unavailable" ? "warn" : "info"](
      "Provider sign-in refused",
      {
        provider_id: providerId,
        kind: error.kind,
        reason: error.reason,
      },
    );
    if (error.kind === "not_found") throw providerOff();
    if (error.kind === "forbidden") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "This account's domain is not allowed here",
        undefined,
        { reason_code: error.reason },
      );
    }
    if (error.kind === "unavailable") {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "Sign-in with this provider is unavailable, try again later",
        { afterSeconds: 1 },
      );
    }
    if (error.kind === "unproven") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "The provider does not show that you signed in again just now",
        undefined,
        { reason_code: error.reason },
      );
    }
    throw new SessionServiceError(
      "UNAUTHORIZED",
      PROVIDER_REJECTED,
      undefined,
      FLOW_ELSEWHERE_REASONS.has(error.reason)
        ? { reason_code: PROVIDER_FLOW_ELSEWHERE }
        : null,
    );
  }
}
