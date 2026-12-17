import { parseRequestId, type WorkspaceRole } from "@werft-ai/contracts";
import {
  type ConsumePasswordResetInput,
  type ConsumePasswordResetResult,
  type IssuePasswordResetInput,
  type IssuePasswordResetResult,
  managesMembers,
  passwordResetVerdict,
} from "@werft-ai/platform";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginMethods,
  loginSettings,
  memberships,
  passwordResets,
  users,
  webSessions,
} from "../schema.ts";
import * as receiptWrites from "../sessions/index.ts";
import {
  adminBySignIn,
  lockLoginSettings,
  passwordOpenTo,
  revokePasswordSessions,
} from "./login-settings.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

/**
 * Replaces the user's open link, if any, and records the issue. The issuer
 * and target rows are locked together in id order, ahead of the target's
 * links (user -> link, as consumePasswordReset and recovery take them), so
 * a reset or disable landing on either one after the route checked them is
 * seen here.
 */
export async function issuePasswordReset(
  db: Database,
  input: IssuePasswordResetInput,
): Promise<IssuePasswordResetResult> {
  return db.transaction(async (tx) => {
    // Ahead of the user rows.
    const settings = await lockLoginSettings(tx, "share");
    const locked = await tx
      .select({ id: users.id, passwordHash: users.passwordHash })
      .from(users)
      .where(
        and(
          inArray(users.id, [input.issuedBy, input.userId]),
          isNull(users.disabledAt),
        ),
      )
      .orderBy(asc(users.id))
      .for("update");
    const roles = await tx
      .select({
        userId: memberships.userId,
        workspaceId: memberships.workspaceId,
        role: memberships.role,
      })
      .from(memberships)
      .where(
        and(
          inArray(memberships.userId, [input.issuedBy, input.userId]),
          isNull(memberships.disabledAt),
        ),
      );
    const issuer = locked.find((row) => row.id === input.issuedBy);
    const verdict = resetVerdictOn(roles, input.issuedBy, input);
    if (
      !issuer ||
      issuer.passwordHash !== input.issuerPasswordHash ||
      verdict === "issuer"
    ) {
      return { outcome: "issuer_changed" };
    }
    const target = roles.find(
      (row) =>
        row.userId === input.userId && row.workspaceId === input.workspaceId,
    );
    if (
      !target ||
      !locked.some(
        (row) => row.id === input.userId && row.passwordHash !== null,
      )
    ) {
      return { outcome: "not_found" };
    }
    if (verdict === "target") {
      return { outcome: "admin_elsewhere" };
    }
    // A password nobody may sign in with is not handed out.
    if (!passwordOpenTo(settings, input.userId)) {
      return { outcome: "password_closed" };
    }
    await tx
      .update(passwordResets)
      .set({ revokedAt: DB_NOW })
      .where(
        and(
          eq(passwordResets.userId, input.userId),
          isNull(passwordResets.usedAt),
          isNull(passwordResets.revokedAt),
        ),
      );
    const [row] = await tx
      .insert(passwordResets)
      .values({
        id: input.id,
        workspaceId: input.workspaceId,
        userId: input.userId,
        tokenHash: input.tokenHash,
        issuedBy: input.issuedBy,
        expiresAt: fromDbNow(input.ttlMs),
      })
      .returning({ expiresAt: passwordResets.expiresAt });
    if (!row) {
      throw new Error("password reset insert returned no row");
    }
    await receiptWrites.insertRequestReceipt(tx, {
      id: input.receiptId,
      ownerId: input.workspaceId,
      requestId: parseRequestId(input.requestId),
      operation: "issue_password_reset",
      targetRef: { user_id: input.userId, workspace_id: input.workspaceId },
      status: "succeeded",
      // A link for another admin is the one that can take over the
      // workspace, so it is told apart from a member's.
      result: {
        target_role: target.role,
        expires_at: row.expiresAt.toISOString(),
      },
      actor: {
        principal: { kind: "user", id: input.issuedBy },
        actor_user_id: input.issuedBy,
        agent_id: null,
      },
    });
    return { outcome: "issued", expiresAt: row.expiresAt };
  });
}

/**
 * The operator CLI's link for an admin. The admin need have no password, and
 * nobody's password vouches for the issue: whoever runs the CLI holds the
 * database. Issuing changes nothing else. The emergency admin is named when the
 * link is used, never here.
 */
export async function issueOperatorPasswordReset(
  db: Database,
  input: {
    id: string;
    email: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    receiptId: string;
  },
): Promise<
  | { outcome: "issued"; userId: string; workspaceId: string; expiresAt: Date }
  /** No live admin has this address. */
  | { outcome: "not_found" }
> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, input.email), isNull(users.disabledAt)))
      .for("update");
    if (!user) return { outcome: "not_found" };
    // An admin where their sign-in lands: the link is to let them back in
    // as one.
    const owned = await adminBySignIn(tx, user.id);
    if (!owned) return { outcome: "not_found" };
    await tx
      .update(passwordResets)
      .set({ revokedAt: DB_NOW })
      .where(
        and(
          eq(passwordResets.userId, user.id),
          isNull(passwordResets.usedAt),
          isNull(passwordResets.revokedAt),
        ),
      );
    const [row] = await tx
      .insert(passwordResets)
      .values({
        id: input.id,
        workspaceId: owned.workspaceId,
        userId: user.id,
        tokenHash: input.tokenHash,
        issuedBy: null,
        expiresAt: fromDbNow(input.ttlMs),
      })
      .returning({ expiresAt: passwordResets.expiresAt });
    if (!row) {
      throw new Error("password reset insert returned no row");
    }
    await receiptWrites.insertSystemReceipt(tx, {
      id: input.receiptId,
      ownerId: owned.workspaceId,
      requestId: null,
      operation: "issue_password_reset",
      targetRef: { user_id: user.id, workspace_id: owned.workspaceId },
      status: "succeeded",
      // No actor: a receipt's actor is a principal, and the CLI is none.
      result: {
        issued_by: "operator_cli",
        target_role: "admin",
        expires_at: row.expiresAt.toISOString(),
      },
    });
    return {
      outcome: "issued",
      userId: user.id,
      workspaceId: owned.workspaceId,
      expiresAt: row.expiresAt,
    };
  });
}

/**
 * Spends the link, sets the password and ends every live session of the
 * user in one transaction. Locks run user row first, then the link, the same
 * order as issuePasswordReset and recovery, so neither can deadlock this.
 * The link's lock makes a second redemption wait and then miss on
 * `used_at`, so a token sets a password at most once.
 */
export async function consumePasswordReset(
  db: Database,
  input: ConsumePasswordResetInput,
): Promise<ConsumePasswordResetResult> {
  return db.transaction(async (tx) => {
    // Who a link is for and who issued it never change, so both are read
    // ahead of the locks they choose.
    const [candidate] = await tx
      .select({
        userId: passwordResets.userId,
        issuedBy: passwordResets.issuedBy,
      })
      .from(passwordResets)
      .where(eq(passwordResets.tokenHash, input.tokenHash));
    if (!candidate) {
      return null;
    }
    // The operator CLI's link names its admin the emergency admin as it sets
    // their password, so it takes the settings for update; an admin's link only
    // depends on them.
    const byOperator = candidate.issuedBy === null;
    const settings = await lockLoginSettings(
      tx,
      byOperator ? "update" : "share",
    );
    if (!byOperator && !passwordOpenTo(settings, candidate.userId)) {
      return null;
    }
    // Disabled after the link was issued: the link dies with the account.
    // An admin's link resets a password that exists; the operator's may be
    // the account's first. The issuer's row is held too, in id order as
    // issuePasswordReset takes both, so a disable of the issuer waits.
    const locked = await tx
      .select({ id: users.id, passwordHash: users.passwordHash })
      .from(users)
      .where(
        and(
          inArray(users.id, [
            candidate.userId,
            ...(candidate.issuedBy === null ? [] : [candidate.issuedBy]),
          ]),
          isNull(users.disabledAt),
        ),
      )
      .orderBy(asc(users.id))
      .for("update");
    const user = locked.find((row) => row.id === candidate.userId);
    if (!user || (!byOperator && user.passwordHash === null)) {
      return null;
    }
    const [reset] = await tx
      .select({
        id: passwordResets.id,
        userId: passwordResets.userId,
        workspaceId: passwordResets.workspaceId,
        issuedBy: passwordResets.issuedBy,
      })
      .from(passwordResets)
      .where(
        and(
          eq(passwordResets.tokenHash, input.tokenHash),
          isNull(passwordResets.usedAt),
          isNull(passwordResets.revokedAt),
          gt(passwordResets.expiresAt, DB_NOW),
        ),
      )
      .for("update");
    if (!reset) {
      return null;
    }
    // A password nobody can log in with is not worth setting. Read without a
    // lock: recovery holds the membership before the user row, the reverse
    // of this transaction.
    const roles = await tx
      .select({
        userId: memberships.userId,
        workspaceId: memberships.workspaceId,
        role: memberships.role,
      })
      .from(memberships)
      .where(
        and(
          inArray(
            memberships.userId,
            locked.map((row) => row.id),
          ),
          isNull(memberships.disabledAt),
        ),
      );
    const member = roles.find(
      (row) =>
        row.userId === reset.userId && row.workspaceId === reset.workspaceId,
    );
    if (!member) {
      return null;
    }
    // What the issuer could issue is asked again as it is now: a link from
    // someone who has since lost the power, or for someone who has since
    // become out of their reach, is withdrawn for good, so giving the power
    // back does not bring it back.
    if (
      reset.issuedBy !== null &&
      resetVerdictOn(roles, reset.issuedBy, member) !== null
    ) {
      await tx
        .update(passwordResets)
        .set({ revokedAt: DB_NOW })
        .where(eq(passwordResets.id, reset.id));
      return { outcome: "withdrawn" };
    }
    // The operator's link is for an admin, and still for one when used: it
    // names them the emergency admin, who must sign in as an admin.
    if (
      byOperator &&
      (await adminBySignIn(tx, reset.userId))?.workspaceId !== reset.workspaceId
    ) {
      return null;
    }
    await tx
      .update(users)
      .set({ passwordHash: input.passwordHash })
      .where(eq(users.id, reset.userId));
    await tx
      .update(passwordResets)
      .set({ usedAt: DB_NOW })
      .where(eq(passwordResets.id, reset.id));
    const revoked = await revokeUserWebSessions(tx, reset.userId);
    const named = byOperator && settings.emergencyAdminUserId !== reset.userId;
    if (byOperator) {
      // An admin who only ever signed in through a provider has no
      // password method yet.
      await tx.execute(
        sql`INSERT INTO ${loginMethods} ("id", "user_id", "kind")
            VALUES (gen_random_uuid(), ${reset.userId}, 'password')
            ON CONFLICT DO NOTHING`,
      );
    }
    if (named) {
      // In the transaction that gives them a password, so whoever is named
      // can sign in with one. An unused link names nobody.
      await tx
        .update(loginSettings)
        .set({ emergencyAdminUserId: reset.userId, updatedAt: DB_NOW });
      // While passwords are closed, whoever was named before is now like
      // everyone else (as when an admin names another).
      if (
        settings.passwordLogin === "emergency_only" &&
        settings.emergencyAdminUserId !== null
      ) {
        await revokePasswordSessions(tx, {
          only: settings.emergencyAdminUserId,
        });
      }
    }
    await receiptWrites.insertRequestReceipt(tx, {
      id: input.receiptId,
      ownerId: reset.workspaceId,
      requestId: parseRequestId(input.requestId),
      operation: "reset_password",
      targetRef: { user_id: reset.userId, workspace_id: reset.workspaceId },
      status: "succeeded",
      result: {
        issued_by: reset.issuedBy ?? "operator_cli",
        sessions_revoked: revoked,
        ...(named
          ? { emergency_admin_before: settings.emergencyAdminUserId }
          : {}),
      },
    });
    return {
      outcome: "reset",
      userId: reset.userId,
      workspaceId: reset.workspaceId,
    };
  });
}

/**
 * passwordResetVerdict on live membership rows of the issuer and the target:
 * `target` is the target's row in the link's workspace.
 */
function resetVerdictOn(
  roles: readonly { userId: string; workspaceId: string; role: string }[],
  issuerId: string,
  target: { userId: string; workspaceId: string },
) {
  const issuer = roles.find(
    (row) => row.userId === issuerId && row.workspaceId === target.workspaceId,
  );
  // The memberships CHECK holds role to the workspace roles.
  return passwordResetVerdict((issuer?.role as WorkspaceRole) ?? null, {
    adminElsewhere: roles.some(
      (row) =>
        row.userId === target.userId &&
        row.workspaceId !== target.workspaceId &&
        managesMembers(row.role),
    ),
  });
}

/** Ends every live session of the user; walks web_sessions_user_live_idx. */
async function revokeUserWebSessions(
  db: Database,
  userId: string,
): Promise<number> {
  const rows = await db
    .update(webSessions)
    .set({ revokedAt: DB_NOW })
    .where(and(eq(webSessions.userId, userId), isNull(webSessions.revokedAt)))
    .returning({ id: webSessions.id });
  await wakeRevokedWebSessions(db, rows);
  return rows.length;
}
