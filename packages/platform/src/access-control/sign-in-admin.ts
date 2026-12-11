import { randomUUID } from "node:crypto";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type { LoginProviderAudit } from "./ports/login-provider-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

/**
 * How people sign in is a signed-in admin's to change, and
 * not an API key's, whatever it holds. Returns who to record the change as.
 */
export async function requireSignInAdmin(
  authorization: AuthorizationPolicy,
  caller: Caller,
): Promise<LoginProviderAudit> {
  await requirePermitted(
    authorization,
    caller,
    "installation.settings.manage",
    {
      kind: "workspace",
      id: caller.ownerId,
    },
  );
  const userId = caller.actor?.userId;
  const workspaceId = caller.actor?.workspaceId;
  if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Only a signed-in person manages the sign-in providers",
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
