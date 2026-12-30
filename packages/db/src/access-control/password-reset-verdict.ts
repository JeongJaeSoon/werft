import { parseRequestId, type WorkspaceRole } from "@werft-ai/contracts";
import { managesMembers, passwordResetVerdict } from "@werft-ai/platform";
import { and, eq, gt, isNull } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { passwordResets, workspaces } from "../schema.ts";
import * as receiptWrites from "../sessions/index.ts";
import type { LockedLoginSettings } from "./login-settings.ts";
import { signInBlocked } from "./member-blocks.ts";
import { isPrimaryOwner } from "./people-locks.ts";

/** The link with this hash, while it can still be used. */
export const livePasswordReset = (tokenHash: Uint8Array) =>
  and(
    eq(passwordResets.tokenHash, tokenHash),
    isNull(passwordResets.usedAt),
    isNull(passwordResets.revokedAt),
    gt(passwordResets.expiresAt, DB_NOW),
  );

/**
 * Null for a link that cannot be used. Whether the person may still set a
 * password is judged as the link is spent, not here.
 */
export async function checkPasswordReset(
  db: Database,
  tokenHash: Uint8Array,
): Promise<{ primaryOwner: boolean } | null> {
  const [row] = await db
    .select({
      userId: passwordResets.userId,
      primaryOwnerUserId: workspaces.primaryOwnerUserId,
    })
    .from(passwordResets)
    .innerJoin(workspaces, eq(workspaces.id, passwordResets.workspaceId))
    .where(livePasswordReset(tokenHash));
  return row ? { primaryOwner: row.primaryOwnerUserId === row.userId } : null;
}

/**
 * Whether the operator's link sets this owner's password now. While passwords
 * are closed, an owner who is not the primary owner only confirms it is them
 * with one. Setting it lifts a block, which would let a blocked one sign in
 * through their provider again, so another owner unblocks them first. Ask with
 * their user row locked.
 */
export const operatorLinkOpenTo = async (
  tx: Database,
  settings: LockedLoginSettings,
  person: { userId: string; workspaceId: string },
): Promise<boolean> =>
  settings.passwordLogin === "on" ||
  (await isPrimaryOwner(tx, person.userId, person.workspaceId)) ||
  !(await signInBlocked(tx, person.userId));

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
      message: "The primary owner's password is not reset by an owner",
    },
  });
}
