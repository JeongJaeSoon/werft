import { parseRequestId, type WorkspaceRole } from "@werft-ai/contracts";
import { managesMembers, passwordResetVerdict } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import * as receiptWrites from "../sessions/index.ts";

/**
 * passwordResetVerdict on live membership rows of the issuer and the target:
 * `target` is the target's row in the link's workspace.
 */
export function resetVerdictOn(
  roles: readonly { userId: string; workspaceId: string; role: string }[],
  issuerId: string,
  target: { userId: string; workspaceId: string },
  primaryOwner: boolean,
) {
  const issuer = roles.find(
    (row) => row.userId === issuerId && row.workspaceId === target.workspaceId,
  );
  // The memberships CHECK holds role to the workspace roles.
  return passwordResetVerdict((issuer?.role as WorkspaceRole) ?? null, {
    primaryOwner,
    adminElsewhere: roles.some(
      (row) =>
        row.userId === target.userId &&
        row.workspaceId !== target.workspaceId &&
        managesMembers(row.role),
    ),
  });
}

/** The record of a link refused because its target is the primary owner. */
export async function recordPrimaryOwnerReset(
  tx: Database,
  input: {
    receiptId: string;
    workspaceId: string;
    userId: string;
    requestId: string;
    issuedBy: string;
  },
): Promise<void> {
  await receiptWrites.insertRequestReceipt(tx, {
    actor: {
      principal: { kind: "user", id: input.issuedBy },
      actor_user_id: input.issuedBy,
      agent_id: null,
    },
    id: input.receiptId,
    ownerId: input.workspaceId,
    requestId: parseRequestId(input.requestId),
    operation: "issue_password_reset",
    targetRef: { user_id: input.userId, workspace_id: input.workspaceId },
    status: "failed",
    result: { reason_code: "primary_owner" },
    error: {
      code: "REVISION_CONFLICT",
      message: "The primary owner's password is not reset by an admin",
    },
  });
}
