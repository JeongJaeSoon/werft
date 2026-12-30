import {
  type AuthorizationRequest,
  type AuthorizationSubject,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
} from "../../access-control/index.ts";
import type { AddressReader } from "../ports/status-store.ts";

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
    scopes: [...scopesForRole("member")],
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
 * Whether a person holds `action` on `resource` now, asked of the policy as the
 * console asks it. Whatever cannot be confirmed is not held, save a store that
 * could not be read: the call fails, to be tried again.
 */
async function holdsOn(
  authorization: AuthorizationPolicy,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  action: AuthorizationRequest["action"],
  resource: { kind: "agent" | "session"; id: string },
  requestId: string,
): Promise<boolean> {
  try {
    const { outcome } = await authorization.authorize({
      subject: personSubject(workspaceId, userId),
      action,
      resource: { ...resource, owner_scope: workspaceId },
      request_id: requestId,
    });
    return outcome === "allow";
  } catch (error) {
    return unlessUndecided(error, false);
  }
}

/** Whether a person holds `action` on the agent now. */
export const personHolds = (
  authorization: AuthorizationPolicy,
  person: { workspaceId: string; agentId: string; userId: string },
  action: AuthorizationRequest["action"],
  requestId: string,
): Promise<boolean> =>
  holdsOn(
    authorization,
    person,
    action,
    { kind: "agent", id: person.agentId },
    requestId,
  );

/** `AddressReader` of who asked, when they `alone` read the answer. */
export const addressReaderOf = async (
  authorization: AuthorizationPolicy,
  agent: { workspaceId: string; agentId: string },
  alone: string | null,
  requestId: string,
): Promise<AddressReader | null> =>
  alone === null
    ? null
    : {
        userId: alone,
        manages: await personHolds(
          authorization,
          { ...agent, userId: alone },
          "egress_request.create",
          requestId,
        ),
      };

/** Whether a person may open the session now. */
export const personReads = (
  authorization: AuthorizationPolicy,
  person: { workspaceId: string; userId: string },
  sessionId: string,
  requestId: string,
): Promise<boolean> =>
  holdsOn(
    authorization,
    person,
    "session.read",
    { kind: "session", id: sessionId },
    requestId,
  );
