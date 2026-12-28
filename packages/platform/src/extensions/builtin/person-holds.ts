import type {
  AuthorizationRequest,
  AuthorizationSubject,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
} from "../../access-control/index.ts";

/** A member as the policy judges them: it reads their role again itself. */
export const personSubject = (
  workspaceId: string,
  userId: string,
): AuthorizationSubject => ({
  principal: {
    kind: "user",
    id: userId,
    workspace_id: workspaceId,
    role: "member",
    scopes: [],
  },
  actor_user_id: userId,
  surface: { kind: "api" },
});

/** `otherwise` for what is refused; a store that could not be read is thrown. */
export const unlessUndecided = <T>(error: unknown, otherwise: T): T => {
  if (error instanceof AuthorizationUndecidedError) throw error;
  return otherwise;
};

/**
 * Whether a person holds `action` on the agent now, asked of the policy as the
 * console asks it. Whatever cannot be confirmed is not held, save a store that
 * could not be read: the call fails, to be tried again.
 */
export async function personHolds(
  authorization: AuthorizationPolicy,
  person: { workspaceId: string; agentId: string; userId: string },
  action: AuthorizationRequest["action"],
  requestId: string,
): Promise<boolean> {
  const { workspaceId, agentId, userId } = person;
  try {
    const { outcome } = await authorization.authorize({
      subject: personSubject(workspaceId, userId),
      action,
      resource: { kind: "agent", id: agentId, owner_scope: workspaceId },
      request_id: requestId,
    });
    return outcome === "allow";
  } catch (error) {
    return unlessUndecided(error, false);
  }
}
