import { randomUUID } from "node:crypto";
import type { RoleAction } from "./permission-policy.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type { LoginProviderAudit } from "./ports/login-provider-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

const manage: RoleAction = "installation.settings.manage";

/**
 * How people sign in is a signed-in admin's to change, and
 * not an API key's, whatever it holds. Returns who to record the change as.
 */
export async function requireSignInAdmin(
  authorization: AuthorizationPolicy,
  caller: Caller,
  actions: Iterable<RoleAction> = [],
): Promise<LoginProviderAudit> {
  for (const action of new Set([manage, ...actions]))
    await requirePermitted(authorization, caller, action, {
      kind: "workspace",
      id: caller.ownerId,
    });
  const userId = caller.actor?.userId;
  const workspaceId = caller.actor?.workspaceId;
  if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Only a signed-in person manages installation settings",
      undefined,
      { reason_code: "role" },
    );
  }
  return {
    userId,
    workspaceId,
    receiptId: randomUUID(),
    requestId: caller.requestId,
  };
}

/**
 * Runs a login-method write. One the store refuses, the workspace having been
 * handed over since the policy allowed it, is asked of the policy again, which
 * records the denial and throws.
 */
export async function asLoginMethodOwner<T>(
  authorization: AuthorizationPolicy,
  caller: Caller,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof SessionServiceError && error.code === "FORBIDDEN") {
      await requireLoginMethodOwner(authorization, caller);
    }
    throw error;
  }
}

/** `requireSignInAdmin` for a change to how people sign in: the primary owner's. */
export async function requireLoginMethodOwner(
  authorization: AuthorizationPolicy,
  caller: Caller,
): Promise<LoginProviderAudit> {
  await requirePermitted(authorization, caller, "login_method.manage", {
    kind: "workspace",
    id: caller.ownerId,
  });
  return requireSignInAdmin(authorization, caller);
}
