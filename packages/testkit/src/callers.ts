import {
  type AuthorizationSubject,
  type Principal,
  SESSION_SCOPE_VALUES,
  type SessionScope,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";

/** A service caller with no stored row: a key of `workspaceId` holding `scopes`. */
export function testCaller(
  workspaceId: string,
  scopes: readonly SessionScope[] = SESSION_SCOPE_VALUES,
): { ownerId: string; subject: AuthorizationSubject; requestId: string } {
  return {
    ownerId: workspaceId,
    subject: {
      principal: {
        kind: "api_key",
        id: workspaceId,
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...scopes],
      },
      surface: { kind: "api" },
    },
    requestId: crypto.randomUUID(),
  };
}

/**
 * A web user holding what `role` grants, for the platform's `callerFor`:
 * testkit does not depend on the platform.
 */
export function userPrincipal(
  id: string,
  workspaceId: string,
  role: WorkspaceRole,
): Principal {
  return {
    kind: "user",
    id,
    workspace_id: workspaceId,
    role,
    scopes: [...scopesForRole(role)],
  };
}
