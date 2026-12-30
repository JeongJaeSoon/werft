import {
  clampDisplayName,
  parseRequestId,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  BootstrapDoneError,
  type BootstrapInput,
  type BootstrapResult,
  type ConsumePasswordResetInput,
  type ConsumePasswordResetResult,
  type ExternalSignInInput,
  type ExternalSignInResult,
  type IdentityUser,
  type InviteSignUpInput,
  type InviteSignUpResult,
  type IssuePasswordResetInput,
  type IssuePasswordResetResult,
  type IssueSetupLinkInput,
  type IssueSetupLinkResult,
  type LiveMembership,
  type MembershipRole,
  SetupLinkEmailMismatchError,
  SetupLinkInvalidError,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import { ensureInstalledRepositoryCeiling } from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  invites,
  loginMethods,
  loginProviders,
  loginSettings,
  memberships,
  passwordResets,
  setupLinks,
  users,
  webSessions,
  workspaces,
} from "../schema.ts";
import * as receiptWrites from "../sessions/index.ts";
import { insertBuiltinAchievementTypes } from "../sessions/index.ts";
import { deletedBy, notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  accountToJoin,
  joinsByAddress,
  signedIn,
  signsInAsAnother,
  waysIn,
  workspaceToJoin,
} from "./company-accounts.ts";
import { webSessionExpiry } from "./login-sessions.ts";
import {
  adminBySignIn,
  emergencyLoginOf,
  type LockedLoginSettings,
  liftBlockAsSystem,
  lockLoginSettings,
  moveEmergencyLogin,
  passwordOpenTo,
} from "./login-settings.ts";
import {
  landingOf,
  MEMBERSHIP_ON,
  revokePasswordLinks,
  signInBlocked,
} from "./member-blocks.ts";
import { newAdminResult } from "./new-admins.ts";
import {
  recordPrimaryOwnerReset,
  resetVerdictOn,
} from "./password-reset-verdict.ts";
import {
  isPrimaryOwner,
  lockInviteParties,
  namePrimaryOwner,
} from "./people-locks.ts";
import { deletePhotoFrom } from "./profiles.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

// Identity queries for the cookie-session path. API keys keep
// their own helpers in queries.ts so that path is untouched.

export async function countUsers(db: Database): Promise<number> {
  const [row] = await db
    .select({ count: sql<string>`count(*)::text` })
    .from(users);
  return Number(row?.count ?? 0);
}

// The epoch a setup link must still carry to work (setupLinks in schema.ts).
const CURRENT_EPOCH = sql`(SELECT last_value FROM setup_link_epoch)`;

// A disabled account and a disabled membership both leave nobody able to
// act as owner, so either one makes the owner "not live".
export async function countLiveAdmins(db: Database): Promise<number> {
  const [row] = await db
    .select({ count: sql<string>`count(*)::text` })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.role, "owner"),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    );
  return Number(row?.count ?? 0);
}

/**
 * First owner + default workspace on an empty install; once users exist and
 * no live owner remains, the owner is added to (or restored in) the existing
 * workspace instead and every session in it ends (one workspace). The advisory
 * lock serialises racing installers; the owner count is re-read under it so the
 * loser gets BootstrapDoneError, not a unique violation.
 */
export async function bootstrapAdmin(
  db: Database,
  input: BootstrapInput,
): Promise<BootstrapResult> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('auth.bootstrap'))`,
    );
    if ((await countLiveAdmins(tx)) > 0) {
      throw new BootstrapDoneError();
    }
    // Ahead of the invite and user rows; written at the end.
    await lockLoginSettings(tx, "update");
    const [spent] = await tx
      .delete(setupLinks)
      .where(
        and(
          eq(setupLinks.tokenHash, input.setupTokenHash),
          gt(setupLinks.expiresAt, DB_NOW),
          eq(setupLinks.epoch, CURRENT_EPOCH),
        ),
      )
      .returning();
    if (!spent) {
      throw new SetupLinkInvalidError();
    }
    // The throw rolls the delete back: the link stays live for its address.
    if (spent.email !== null && spent.email !== input.email) {
      throw new SetupLinkEmailMismatchError();
    }
    // Any other link dies with the owner it would have made.
    await tx.delete(setupLinks);
    const [existing] = await tx
      .select()
      .from(workspaces)
      .orderBy(asc(workspaces.createdAt), asc(workspaces.id))
      .limit(1);
    const recovered = (await countUsers(tx)) > 0;
    if (recovered && existing) {
      // An invite issued before recovery would let its holder in as the lost
      // owners chose; revoked before any user row is locked (invite first).
      await tx
        .update(invites)
        .set({ revokedAt: DB_NOW })
        .where(
          and(
            eq(invites.workspaceId, existing.id),
            isNull(invites.acceptedAt),
            isNull(invites.revokedAt),
          ),
        );
      // That update may have waited on an accept that made a live owner.
      if ((await countLiveAdmins(tx)) > 0) {
        throw new BootstrapDoneError();
      }
      // Every user this transaction will write, in id order, before the
      // first write: a reset issue locks its issuer and target the same way,
      // so neither waits on a row the other holds.
      const members = tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(eq(memberships.workspaceId, existing.id));
      await tx
        .select({ id: users.id })
        .from(users)
        .where(or(inArray(users.id, members), eq(users.email, input.email)))
        .orderBy(asc(users.id))
        .for("no key update");
    }
    const workspace =
      existing ??
      (
        await tx
          .insert(workspaces)
          .values({
            id: input.workspaceId,
            slug: input.workspaceSlug,
            name: input.workspaceName,
            // Only here: every other workspace reads as off without it.
            settings: { new_agent_packages: true },
          })
          .returning()
      )[0];
    // The recovering operator proves control of the install, not of the
    // address; an existing account with this email gets the new password,
    // the same power a password reset would give.
    const [restored] = recovered
      ? await tx
          .update(users)
          .set({ passwordHash: input.passwordHash, disabledAt: null })
          .where(eq(users.email, input.email))
          .returning()
      : [];
    const user =
      restored ??
      (
        await tx
          .insert(users)
          .values({
            id: input.userId,
            email: input.email,
            passwordHash: input.passwordHash,
            displayName: input.displayName,
          })
          .returning()
      )[0];
    if (!user || !workspace) {
      throw new Error("bootstrap insert returned no row");
    }
    if (!existing) {
      await insertBuiltinAchievementTypes(tx, workspace.id);
      // A workspace is born with its repository ceiling written, so a null
      // ceiling (which rejects everything) never reaches a new workspace.
      await ensureInstalledRepositoryCeiling(tx, workspace.id);
      // Recovery writes recover_owner under the same id below instead.
      if (!recovered) {
        await receiptWrites.insertPrincipalReceipt(tx, input, {
          id: input.receiptId,
          ownerId: workspace.id,
          operation: "bootstrap_owner",
          targetRef: {
            resource: { kind: "workspace", id: workspace.id },
            workspace_id: workspace.id,
          },
          status: "succeeded",
          result: {
            user_id: user.id,
            setup_link: {
              id: spent.id,
              created_at: spent.createdAt.toISOString(),
            },
          },
        });
      }
    }
    await tx
      .insert(loginMethods)
      .values({ id: input.loginMethodId, userId: user.id, kind: "password" })
      .onConflictDoNothing();
    await tx
      .insert(memberships)
      .values({ workspaceId: workspace.id, userId: user.id, role: "owner" })
      .onConflictDoUpdate({
        target: [memberships.workspaceId, memberships.userId],
        set: { role: "owner", ...MEMBERSHIP_ON },
      });
    // The only live owner, and one with a password: the primary owner, who
    // signs in with it also while passwords are closed.
    await tx
      .update(loginSettings)
      .set({ emergencyLoginUserId: user.id, updatedAt: DB_NOW });
    await namePrimaryOwner(tx, workspace.id, user.id);
    if (recovered) {
      const members = tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(eq(memberships.workspaceId, workspace.id));
      // Every member's row, in id order, before links and sessions: a login
      // holds its user's row while it inserts a session, so this waits for
      // it to commit and the revocation below sees that session too. NO KEY
      // UPDATE still waits for that FOR UPDATE but not for the KEY SHARE an
      // in-flight reset issue holds on its issuer through the FK.
      await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, members))
        .orderBy(asc(users.id))
        .for("no key update");
      // A link issued before recovery would let its holder take the
      // recovered account straight back. Links before sessions: the same
      // user -> link -> session lock order consumePasswordReset takes.
      await tx
        .update(passwordResets)
        .set({ revokedAt: DB_NOW })
        .where(
          and(
            eq(passwordResets.workspaceId, workspace.id),
            isNull(passwordResets.usedAt),
            isNull(passwordResets.revokedAt),
          ),
        );
      const revoked = await tx
        .update(webSessions)
        .set({ revokedAt: DB_NOW })
        .where(
          and(
            isNull(webSessions.revokedAt),
            inArray(webSessions.userId, members),
          ),
        )
        .returning({ id: webSessions.id });
      await wakeRevokedWebSessions(tx, revoked);
      await receiptWrites.insertPrincipalReceipt(tx, input, {
        id: input.receiptId,
        ownerId: workspace.id,
        operation: "recover_owner",
        targetRef: {
          resource: { kind: "workspace", id: workspace.id },
          workspace_id: workspace.id,
        },
        status: "succeeded",
        result: {
          user_id: user.id,
          existing_user: restored !== undefined,
          sessions_revoked: revoked.length,
          ...newAdminResult("owner", user.id, null),
        },
      });
    }
    return { user, workspace, recovered };
  });
}

/**
 * Under the bootstrap lock, so a link cannot be issued after a bootstrap
 * that made an owner has read the count but before it commits. An owner made
 * live some other way is not locked out here: the link only works while no
 * live owner exists, and losing that owner later advances the epoch the link
 * carries, so it never reopens recovery.
 */
export async function issueSetupLink(
  db: Database,
  input: IssueSetupLinkInput,
): Promise<IssueSetupLinkResult> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('auth.bootstrap'))`,
    );
    if ((await countLiveAdmins(tx)) > 0) {
      return { outcome: "admin_exists" };
    }
    await tx.delete(setupLinks);
    const [row] = await tx
      .insert(setupLinks)
      .values({
        id: input.id,
        tokenHash: input.tokenHash,
        email: input.email,
        expiresAt: fromDbNow(input.ttlMs),
        epoch: CURRENT_EPOCH,
      })
      .returning({ expiresAt: setupLinks.expiresAt });
    if (!row) throw new Error("setup link insert returned no row");
    return { outcome: "issued", expiresAt: row.expiresAt };
  });
}

export async function setupLinkIsLive(
  db: Database,
  tokenHash: Uint8Array,
): Promise<boolean> {
  const [row] = await db
    .select({ tokenHash: setupLinks.tokenHash })
    .from(setupLinks)
    .where(
      and(
        eq(setupLinks.tokenHash, tokenHash),
        gt(setupLinks.expiresAt, DB_NOW),
        eq(setupLinks.epoch, CURRENT_EPOCH),
      ),
    );
  // An owner made live while the link was out: bootstrap would refuse it too.
  return row !== undefined && (await countLiveAdmins(db)) === 0;
}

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
    const verdict = resetVerdictOn(
      roles,
      input.issuedBy,
      input,
      // The target's user row is locked, so naming them waits.
      await isPrimaryOwner(tx, input.userId, null),
    );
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
    if (verdict === "primary_owner") {
      await recordPrimaryOwnerReset(tx, input);
    }
    // Whoever it is for: the operator's command alone resets a password then.
    if (settings.passwordLogin !== "on") {
      return { outcome: "password_closed" };
    }
    if (verdict === "target") {
      return { outcome: "admin_elsewhere" };
    }
    if (verdict === "primary_owner") {
      return { outcome: "primary_owner" };
    }
    await revokePasswordLinks(tx, input.userId);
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
      // A link for another owner is the one that can take over the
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
 * The operator CLI's link for an owner. The owner need have no password, and
 * nobody's password vouches for the issue: whoever runs the CLI holds the
 * database. Issuing changes nothing else.
 */
export async function issueOperatorPasswordReset(
  db: Database,
  input: OperatorPasswordLink & { email: string },
): Promise<
  | { outcome: "issued"; userId: string; workspaceId: string; expiresAt: Date }
  /** No live owner has this address. */
  | { outcome: "not_found" }
  /** Passwords are closed, and only the primary owner signs in with one. */
  | { outcome: "not_primary_owner" }
> {
  return db.transaction(async (tx) => {
    const settings = await lockLoginSettings(tx, "share");
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, input.email), isNull(users.disabledAt)))
      .for("update");
    if (!user) return { outcome: "not_found" };
    // An owner where their sign-in lands: it is to let them back in as one.
    const owned = await adminBySignIn(tx, user.id);
    if (!owned) return { outcome: "not_found" };
    const person = { userId: user.id, workspaceId: owned.workspaceId };
    if (!(await passwordUsableBy(tx, settings, person)))
      return { outcome: "not_primary_owner" };
    const expiresAt = await writeOperatorPasswordLink(tx, person, input);
    return { outcome: "issued", ...person, expiresAt };
  });
}

/** Whether a password set now lets this owner in: any owner while passwords are open, else the primary owner. */
const passwordUsableBy = async (
  tx: Database,
  settings: LockedLoginSettings,
  person: { userId: string; workspaceId: string },
): Promise<boolean> =>
  settings.passwordLogin === "on" ||
  (await isPrimaryOwner(tx, person.userId, person.workspaceId));

export type OperatorPasswordLink = {
  id: string;
  tokenHash: Uint8Array;
  ttlMs: number;
  receiptId: string;
};

/** For a caller that holds the person's user row for update. */
export async function writeOperatorPasswordLink(
  tx: Database,
  { userId, workspaceId }: { userId: string; workspaceId: string },
  link: OperatorPasswordLink,
): Promise<Date> {
  await revokePasswordLinks(tx, userId);
  const [row] = await tx
    .insert(passwordResets)
    .values({
      id: link.id,
      workspaceId,
      userId,
      tokenHash: link.tokenHash,
      issuedBy: null,
      expiresAt: fromDbNow(link.ttlMs),
    })
    .returning({ expiresAt: passwordResets.expiresAt });
  if (!row) throw new Error("password reset insert returned no row");
  await receiptWrites.insertSystemReceipt(tx, {
    id: link.receiptId,
    ownerId: workspaceId,
    requestId: null,
    operation: "issue_password_reset",
    targetRef: { user_id: userId, workspace_id: workspaceId },
    status: "succeeded",
    // No actor: a receipt's actor is a principal, and the CLI is none.
    result: {
      issued_by: "operator_cli",
      target_role: "owner",
      expires_at: row.expiresAt.toISOString(),
    },
  });
  return row.expiresAt;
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
    // The operator's link may move the sign-in closed passwords leave open, so
    // it takes the settings for update; an owner's only depends on them.
    const byOperator = candidate.issuedBy === null;
    const settings = await lockLoginSettings(
      tx,
      byOperator ? "update" : "share",
    );
    if (!byOperator && settings.passwordLogin !== "on") {
      return null;
    }
    // Disabled after the link was issued: the link dies with the account.
    // An owner's link resets a password that exists; the operator's may be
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
      resetVerdictOn(
        roles,
        reset.issuedBy,
        member,
        await isPrimaryOwner(tx, reset.userId, null),
      ) !== null
    ) {
      await tx
        .update(passwordResets)
        .set({ revokedAt: DB_NOW })
        .where(eq(passwordResets.id, reset.id));
      return { outcome: "withdrawn" };
    }
    // The operator's link is for an owner, and still for one when used; while
    // passwords are closed, for the primary owner alone, who signs in with one.
    if (
      byOperator &&
      ((await adminBySignIn(tx, reset.userId))?.workspaceId !==
        reset.workspaceId ||
        !(await passwordUsableBy(tx, settings, reset)))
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
    if (byOperator) {
      // An owner who only ever signed in through a provider has no
      // password method yet.
      await tx.execute(
        sql`INSERT INTO ${loginMethods} ("id", "user_id", "kind")
            VALUES (gen_random_uuid(), ${reset.userId}, 'password')
            ON CONFLICT DO NOTHING`,
      );
    }
    // The link is the server operator's word that they may come back in.
    if (byOperator) await liftBlockAsSystem(tx, reset, "password_reset");
    const moved = await moveEmergencyLogin(tx, settings, reset.userId);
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
        ...(moved && { emergency_login_before: moved.from }),
      },
    });
    return {
      outcome: "reset",
      userId: reset.userId,
      workspaceId: reset.workspaceId,
    };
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

/** Login lookup; a disabled account is indistinguishable from a missing one. */
export async function findUserForLogin(
  db: Database,
  email: string,
): Promise<IdentityUser | null> {
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.email, email), isNull(users.disabledAt)))
    .limit(1);
  return row ?? null;
}

/**
 * Inserts the session and keeps the user's rows bounded in the same
 * transaction: expired and revoked rows are deleted, and only the newest
 * `maxLive` live sessions survive, so the table holds at most users x
 * maxLive rows however often anyone logs in. The user row is locked first
 * so two concurrent logins cannot both leave maxLive + 1, and so a password
 * reset that lands between the login's check and this insert is seen here:
 * the verified hash must still be the stored one, or no session is made.
 */
export async function createWebSession(
  db: Database,
  input: {
    id: string;
    userId: string;
    verifiedPasswordHash: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    userAgent: string | null;
    maxLive: number;
  },
): Promise<{ expiresAt: Date } | null> {
  return db.transaction(async (tx) => {
    // Held until the session is in: closing passwords waits for this and then
    // ends the session with the others.
    const settings = await lockLoginSettings(tx, "share");
    if (!passwordOpenTo(settings, input.userId)) {
      return null;
    }
    const [current] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(and(eq(users.id, input.userId), isNull(users.disabledAt)))
      .for("update");
    if (current?.passwordHash !== input.verifiedPasswordHash) {
      return null;
    }
    // A block leaves the one way in that closed passwords leave.
    if (
      emergencyLoginOf(settings) !== input.userId &&
      (await signInBlocked(tx, input.userId))
    ) {
      return null;
    }
    // Every account with a password has this row since 0138; the insert
    // only repairs one that lost it, so no session goes without its method.
    await tx.execute(
      sql`INSERT INTO ${loginMethods} ("id", "user_id", "kind")
          VALUES (gen_random_uuid(), ${input.userId}, 'password')
          ON CONFLICT DO NOTHING`,
    );
    // Recorded with the session or not at all: what the person's list of
    // sign-in methods shows as the last time the password was used.
    const [method] = await tx
      .update(loginMethods)
      .set({ lastLoginAt: DB_NOW })
      .where(
        and(
          eq(loginMethods.userId, input.userId),
          eq(loginMethods.kind, "password"),
          notDeleted(loginMethods),
        ),
      )
      .returning({ id: loginMethods.id });
    if (!method) {
      throw new Error("password login method is missing after its insert");
    }
    return insertWebSession(tx, { ...input, loginMethodId: method.id });
  });
}

type WebSessionInput = {
  id: string;
  userId: string;
  /** The login_methods row the user signed in with. */
  loginMethodId: string;
  tokenHash: Uint8Array;
  ttlMs: number;
  userAgent: string | null;
  maxLive: number;
};

// The caller holds the user's row lock, so two logins cannot both leave
// maxLive + 1 live sessions.
async function insertWebSession(
  tx: Database,
  input: WebSessionInput,
): Promise<{ expiresAt: Date }> {
  await tx
    .delete(webSessions)
    .where(
      and(
        eq(webSessions.userId, input.userId),
        or(
          lte(webSessions.expiresAt, DB_NOW),
          isNotNull(webSessions.revokedAt),
        ),
      ),
    );
  const [row] = await tx
    .insert(webSessions)
    .values({
      id: input.id,
      userId: input.userId,
      tokenHash: input.tokenHash,
      // Not the column default now(): that is the transaction start, and
      // a login that waited longest for the user lock would sort oldest.
      createdAt: DB_NOW,
      expiresAt: webSessionExpiry(input.ttlMs, DB_NOW),
      lastSeenAt: DB_NOW,
      userAgent: input.userAgent,
      loginMethodId: input.loginMethodId,
    })
    .returning({ expiresAt: webSessions.expiresAt });
  if (!row) {
    throw new Error("web session insert returned no row");
  }
  const keep = tx
    .select({ id: webSessions.id })
    .from(webSessions)
    .where(
      and(eq(webSessions.userId, input.userId), ne(webSessions.id, input.id)),
    )
    .orderBy(desc(webSessions.createdAt), desc(webSessions.id))
    .limit(Math.max(0, input.maxLive - 1));
  const evicted = await tx
    .delete(webSessions)
    .where(
      and(
        eq(webSessions.userId, input.userId),
        ne(webSessions.id, input.id),
        notInArray(webSessions.id, keep),
      ),
    )
    .returning({ id: webSessions.id });
  await wakeRevokedWebSessions(tx, evicted);
  return row;
}

/**
 * Whether an enabled account may have an external account of `issuer`
 * linked to it by its verified address, and the membership it then signs
 * in through. Also what a provider test previews, so the two cannot drift.
 */
export async function verifiedEmailJoinOf(
  db: Database,
  userId: string,
  issuer: string,
): Promise<LiveMembership | "rejected" | "link_required"> {
  const membership = await landingOf(db, userId);
  if (!membership) return "rejected";
  // The primary owner is joined too: the link adds a way in and leaves
  // the password, so the break-glass sign-in stays as it was.
  const [sameIssuer] = await db
    .select({ id: loginMethods.id })
    .from(loginMethods)
    .where(waysIn(userId, issuer));
  return sameIssuer && !(await joinsByAddress(db, { userId, issuer }))
    ? "link_required"
    : membership;
}

type VerifiedEmailLink =
  | {
      outcome: "signed_in";
      userId: string;
      workspaceId: string;
      role: MembershipRole;
      expiresAt: Date;
    }
  | { outcome: "no_account" }
  | { outcome: "link_required" }
  | { outcome: "address_held" }
  | { outcome: "rejected" };

/**
 * Links an external account with no link yet to the one account that has
 * the address the provider vouches for, unconfirmed, and signs that account
 * in. The only path that joins by email, for a sign-in and an invite's
 * sign-up alike. `vouchedEmail` must be normalized and owned by the person by
 * the provider's word (ownsAddress); without one nothing is joined.
 *
 * The caller holds the subject lock, the provider row FOR SHARE and the
 * address lock; this locks the user, then writes method, receipt, session.
 *
 * Refused: a disabled account or one with no live membership (`rejected`,
 * which says nothing of the account); one that has another subject of this
 * issuer (`link_required`); one a followed provider gave away (`address_held`).
 */
async function linkByVerifiedEmail(
  tx: Database,
  input: LinkInput & { vouchedEmail: string },
): Promise<VerifiedEmailLink> {
  const [user] = await tx
    .select({ id: users.id, disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.email, input.vouchedEmail))
    .for("update");
  if (!user) return { outcome: "no_account" };
  if (user.disabledAt !== null) return { outcome: "rejected" };
  const signsIn = { ...input, address: input.vouchedEmail, userId: user.id };
  if (await signsInAsAnother(tx, signsIn)) return { outcome: "address_held" };
  const membership = await verifiedEmailJoinOf(tx, user.id, input.issuer);
  if (typeof membership === "string") return { outcome: membership };
  return linkAndSignIn(tx, input, {
    userId: user.id,
    membership,
    via: "verified_email",
    emailAtLink: input.vouchedEmail,
  });
}

type LinkInput = Pick<
  ExternalSignInInput,
  | "issuer"
  | "subject"
  | "accountId"
  | "newLoginMethodId"
  | "receiptId"
  | "requestId"
> & {
  providerId: string;
  session: Omit<WebSessionInput, "userId" | "loginMethodId">;
};

/**
 * Signs a new account in, by the id the provider's list has for it, as the
 * member an owner took it for. No word on its address is asked for. Null where
 * it is nobody's (`accountToJoin`). Locks the user as `linkByVerifiedEmail`.
 */
async function linkByCompanyAccount(tx: Database, input: LinkInput) {
  const userId = await accountToJoin(tx, input);
  if (userId === null) return null;
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  const membership = user ? await landingOf(tx, user.id) : null;
  // Asked again under the lock: another sign-in may have come first.
  if (!membership || (await accountToJoin(tx, input)) !== userId) return null;
  return linkAndSignIn(tx, input, {
    userId,
    membership,
    via: "company_account",
    emailAtLink: null,
  });
}

/**
 * Links the account to the person, whose row is locked, unconfirmed, and signs
 * them in. What they signed in with at the provider before, which is only left
 * where this one takes its place, ends with its sessions.
 */
async function linkAndSignIn(
  tx: Database,
  input: LinkInput,
  {
    userId,
    membership,
    via,
    emailAtLink,
  }: {
    userId: string;
    membership: LiveMembership;
    via: "verified_email" | "company_account";
    emailAtLink: string | null;
  },
) {
  const replaced = await tx
    .update(loginMethods)
    .set(deletedBy(userId))
    .where(waysIn(userId, input.issuer))
    .returning({ id: loginMethods.id });
  if (replaced.length > 0) {
    const revoked = await tx
      .update(webSessions)
      .set({ revokedAt: DB_NOW })
      .where(
        and(
          inArray(
            webSessions.loginMethodId,
            replaced.map(({ id }) => id),
          ),
          isNull(webSessions.revokedAt),
        ),
      )
      .returning({ id: webSessions.id });
    await wakeRevokedWebSessions(tx, revoked);
    for (const { id } of replaced) await deletePhotoFrom(tx, id);
  }
  await signedIn(tx, { ...input, userId, as: "new" });
  await tx.insert(loginMethods).values({
    id: input.newLoginMethodId,
    userId,
    kind: "oidc",
    issuer: input.issuer,
    subject: input.subject,
    emailAtLink,
    lastLoginAt: DB_NOW,
    confirmed: false,
  });
  // The receipt a link from a session writes, marked as made by neither.
  await receiptWrites.insertRequestReceipt(tx, {
    id: input.receiptId,
    ownerId: membership.workspaceId,
    requestId: parseRequestId(input.requestId),
    operation: "link_login_method",
    targetRef: {
      resource: { kind: "workspace", id: membership.workspaceId },
      workspace_id: membership.workspaceId,
    },
    status: "succeeded",
    result: {
      login_method_id: input.newLoginMethodId,
      provider_id: input.providerId,
      issuer: input.issuer,
      via,
      ...(replaced.length > 0 && {
        replaced_login_method_ids: replaced.map(({ id }) => id),
      }),
    },
    actor: {
      principal: { kind: "user", id: userId },
      actor_user_id: userId,
      agent_id: null,
    },
  });
  const { expiresAt } = await insertWebSession(tx, {
    ...input.session,
    userId,
    loginMethodId: input.newLoginMethodId,
  });
  return {
    outcome: "signed_in" as const,
    userId,
    ...membership,
    expiresAt,
  };
}

/**
 * The advisory lock of one external account, then its provider row FOR
 * SHARE: false when the provider is no longer on with the settings the flow
 * ran against. Every sign-in, sign-up and link through a provider opens with
 * these two, in this order.
 */
export async function lockSubjectAndProvider(
  tx: Database,
  kind: "oidc",
  input: {
    issuer: string;
    subject: string;
    provider: { id: string; configRevision: number };
  },
): Promise<boolean> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`login:${kind}:${input.issuer}:${input.subject}`}))`,
  );
  const [provider] = await tx
    .select({ id: loginProviders.id })
    .from(loginProviders)
    .where(
      and(
        eq(loginProviders.id, input.provider.id),
        eq(loginProviders.enabled, true),
        eq(loginProviders.issuer, input.issuer),
        eq(loginProviders.configRevision, input.provider.configRevision),
        notDeleted(loginProviders),
      ),
    )
    .for("share");
  return provider !== undefined;
}

/** For an account a provider's sign-in made: what a password accept writes. */
async function insertInviteTaken(
  tx: Database,
  input: Pick<
    InviteSignUpInput,
    "receiptId" | "requestId" | "newUserId" | "issuer"
  >,
  invite: { id: string; workspaceId: string; role: string; invitedBy: string },
): Promise<void> {
  const { newUserId } = input;
  const role = invite.role as MembershipRole;
  await receiptWrites.insertRequestReceipt(tx, {
    id: input.receiptId,
    ownerId: invite.workspaceId,
    requestId: parseRequestId(input.requestId),
    actor: {
      principal: { kind: "user", id: newUserId },
      actor_user_id: newUserId,
      agent_id: null,
    },
    operation: "accept_invite",
    targetRef: {
      resource: { kind: "invite", id: invite.id },
      workspace_id: invite.workspaceId,
    },
    status: "succeeded",
    result: {
      user_id: newUserId,
      role,
      new_account: true,
      login_method: "oidc",
      issuer: input.issuer,
      ...newAdminResult(role, newUserId, invite.invitedBy),
    },
  });
}

/**
 * The first-entry rules for an external login, first match wins: a linked
 * (issuer, subject) signs in as its user; otherwise a new account an owner took
 * for a member's is linked to them (linkByCompanyAccount), or an address the
 * provider vouches for that already has an account to that one
 * (linkByVerifiedEmail), and only an address with no account may be admitted by
 * a live invite or by JIT. Concurrent first logins of one external account
 * are serialised by the advisory lock, so the second one finds the link the
 * first made.
 *
 * Locks run subject, then provider row, then email, invite, user, login
 * method, session. The provider row is held FOR SHARE to the end, so
 * turning the provider off waits for this session and then ends it
 * (disableLoginProvider), or comes first and this makes none.
 */
export async function signInWithExternalIdentity(
  db: Database,
  input: ExternalSignInInput,
): Promise<ExternalSignInResult> {
  return db.transaction(async (tx) => {
    if (!(await lockSubjectAndProvider(tx, input.kind, input))) {
      return { outcome: "provider_off" };
    }
    const [linked] = await tx
      .select({ id: loginMethods.id, userId: loginMethods.userId })
      .from(loginMethods)
      .where(
        and(
          eq(loginMethods.kind, input.kind),
          eq(loginMethods.issuer, input.issuer),
          eq(loginMethods.subject, input.subject),
          notDeleted(loginMethods),
        ),
      );
    if (linked) {
      const [user] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, linked.userId), isNull(users.disabledAt)))
        .for("update");
      const membership = user ? await landingOf(tx, user.id) : null;
      if (!membership) {
        return { outcome: "rejected" };
      }
      // The link was read before the user lock; it may have been removed
      // while this waited.
      const [stillLinked] = await tx
        .update(loginMethods)
        .set({ lastLoginAt: DB_NOW })
        .where(and(eq(loginMethods.id, linked.id), notDeleted(loginMethods)))
        .returning({ id: loginMethods.id });
      if (!stillLinked) {
        return { outcome: "rejected" };
      }
      await signedIn(tx, { ...input, userId: linked.userId, as: "before" });
      const { expiresAt } = await insertWebSession(tx, {
        ...input.session,
        userId: linked.userId,
        loginMethodId: linked.id,
      });
      return {
        outcome: "signed_in",
        via: "linked",
        userId: linked.userId,
        ...membership,
        expiresAt,
      };
    }
    const providerId = input.provider.id;
    const known = await linkByCompanyAccount(tx, { ...input, providerId });
    if (known) return { ...known, via: "company_account" };
    // Past this point everything is decided by the address.
    const email = input.email;
    if (email === null) {
      return { outcome: "rejected" };
    }
    // Two subjects may claim one address; the second must see the first's
    // account. Always taken after the subject lock.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`login-email:${email}`}))`,
    );
    const [existing] = await tx
      .select({ disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.email, email));
    if (existing) {
      // Only someone the provider says owns the address now may join it or
      // learn it has one.
      if (existing.disabledAt !== null || !input.ownsEmail) {
        return { outcome: "rejected" };
      }
      const joined = await linkByVerifiedEmail(tx, {
        ...input,
        vouchedEmail: email,
        providerId,
      });
      if (joined.outcome !== "signed_in") {
        // The account was read before its row lock; one removed meanwhile
        // admits nobody by the rules below either.
        return joined.outcome === "no_account"
          ? { outcome: "rejected" }
          : joined;
      }
      return { ...joined, via: "verified_email" };
    }
    const [invite] = !input.ownsEmail
      ? []
      : await tx
          .select({
            id: invites.id,
            workspaceId: invites.workspaceId,
            role: invites.role,
            invitedBy: invites.invitedBy,
          })
          .from(invites)
          .where(
            and(
              eq(invites.email, email),
              isNull(invites.acceptedAt),
              isNull(invites.revokedAt),
              gt(invites.expiresAt, DB_NOW),
            ),
          )
          .orderBy(asc(invites.createdAt), asc(invites.id))
          .limit(1)
          .for("update");
    const inviteLive =
      invite !== undefined &&
      (await lockInviteParties(tx, { ...invite, email })).live;
    let admission: {
      via: "invite" | "jit";
      workspaceId: string;
      role: MembershipRole;
    };
    if (invite && inviteLive) {
      admission = {
        via: "invite",
        workspaceId: invite.workspaceId,
        role: invite.role as MembershipRole,
      };
    } else {
      // An address the provider does not vouch for joins nothing by itself.
      const jitRole = input.ownsEmail ? input.jitRole : null;
      const workspaceId = jitRole && (await workspaceToJoin(tx, email));
      if (!workspaceId || !jitRole) return { outcome: "rejected" };
      admission = { via: "jit", workspaceId, role: jitRole };
    }
    await tx.insert(users).values({
      id: input.newUserId,
      email,
      passwordHash: null,
      displayName: input.displayName,
    });
    await tx.insert(memberships).values({
      workspaceId: admission.workspaceId,
      userId: input.newUserId,
      role: admission.role,
    });
    await tx.insert(loginMethods).values({
      id: input.newLoginMethodId,
      userId: input.newUserId,
      kind: input.kind,
      issuer: input.issuer,
      subject: input.subject,
      emailAtLink: email,
      lastLoginAt: DB_NOW,
    });
    if (admission.via === "invite" && invite) {
      await tx
        .update(invites)
        .set({ acceptedAt: DB_NOW })
        .where(eq(invites.id, invite.id));
      await insertInviteTaken(tx, input, invite);
    }
    const { expiresAt } = await insertWebSession(tx, {
      ...input.session,
      userId: input.newUserId,
      loginMethodId: input.newLoginMethodId,
    });
    return {
      outcome: "signed_in",
      via: admission.via,
      userId: input.newUserId,
      workspaceId: admission.workspaceId,
      role: admission.role,
      expiresAt,
    };
  });
}

const inviteExpiredWhileWaiting = new TxSignal("invite_expired_while_waiting");

/**
 * A sign-up through a provider by invite token. The invite is what admits: the
 * one the flow was started with, read again under its row lock. The provider's
 * word decides who is signing up, never which address or which account; the
 * first-entry rules of a sign-in are not consulted, so a flow that began from
 * an invite cannot end as an ordinary sign-in.
 *
 * Locks run as in signInWithExternalIdentity: subject, provider row, the
 * invite's address, invite, then the new rows.
 */
export async function signUpWithInvite(
  db: Database,
  input: InviteSignUpInput,
): Promise<InviteSignUpResult> {
  return db
    .transaction(async (tx): Promise<InviteSignUpResult> => {
      if (!(await lockSubjectAndProvider(tx, "oidc", input))) {
        return { outcome: "provider_off" };
      }
      // An invite's address never changes, so reading it unlocked is enough
      // to name the lock every path that creates an account takes.
      const [named] = await tx
        .select({ email: invites.email })
        .from(invites)
        .where(eq(invites.id, input.inviteId));
      if (!named) return { outcome: "invite_gone" };
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`login-email:${named.email}`}))`,
      );
      const [invite] = await tx
        .select({
          id: invites.id,
          email: invites.email,
          workspaceId: invites.workspaceId,
          role: invites.role,
          invitedBy: invites.invitedBy,
        })
        .from(invites)
        .where(
          and(
            eq(invites.id, input.inviteId),
            isNull(invites.acceptedAt),
            isNull(invites.revokedAt),
            gt(invites.expiresAt, DB_NOW),
          ),
        )
        .for("update");
      // Ahead of the link below: a dead invite signs nobody in, linked or not.
      if (!invite || !(await lockInviteParties(tx, invite)).live) {
        return { outcome: "invite_gone" };
      }
      // Asked again after every wait that ends in an answer about somebody.
      const expired = async () =>
        (await tx.$count(
          invites,
          and(eq(invites.id, invite.id), gt(invites.expiresAt, DB_NOW)),
        )) === 0;
      const [linked] = await tx
        .select({ id: loginMethods.id })
        .from(loginMethods)
        .where(
          and(
            eq(loginMethods.kind, "oidc"),
            eq(loginMethods.issuer, input.issuer),
            eq(loginMethods.subject, input.subject),
            notDeleted(loginMethods),
          ),
        );
      if (linked) return { outcome: "already_linked" };
      const role = invite.role as MembershipRole;
      const created = await tx
        .insert(users)
        .values({
          id: input.newUserId,
          email: invite.email,
          passwordHash: null,
          displayName: clampDisplayName(
            input.name ?? invite.email.slice(0, invite.email.indexOf("@")),
          ),
        })
        .onConflictDoNothing({ target: users.email })
        .returning({ id: users.id });
      // The address has an account, enabled or not. Whoever holds the token
      // knows the address already, so saying so tells them nothing new. The
      // insert may have waited for that account to be made, past the expiry.
      if (created.length === 0) {
        if (await expired()) return { outcome: "invite_gone" };
        // The token names the address, never the account: only the
        // provider vouching for that same address joins it, as a sign-in
        // would. The invite admits nobody new, so it stays unspent.
        if (input.vouchedEmail !== invite.email) {
          return { outcome: "link_required" };
        }
        // The link below takes this lock too; waiting for it here lets the
        // expiry be judged after the wait, before anything is written.
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, invite.email))
          .for("update");
        if (await expired()) return { outcome: "invite_gone" };
        const joined = await linkByVerifiedEmail(tx, {
          ...input,
          vouchedEmail: invite.email,
          providerId: input.provider.id,
        });
        // The insert above found the account; the token holder may see a refusal.
        if (joined.outcome === "address_held") return joined;
        if (joined.outcome !== "signed_in") return { outcome: "link_required" };
        return { ...joined, via: "verified_email" };
      }
      await tx.insert(memberships).values({
        workspaceId: invite.workspaceId,
        userId: input.newUserId,
        role,
      });
      await tx.insert(loginMethods).values({
        id: input.newLoginMethodId,
        userId: input.newUserId,
        kind: "oidc",
        issuer: input.issuer,
        subject: input.subject,
        emailAtLink: input.vouchedEmail,
        lastLoginAt: DB_NOW,
      });
      // The invite was live when locked; the waits since can outlast it.
      const spent = await tx
        .update(invites)
        .set({ acceptedAt: DB_NOW })
        .where(and(eq(invites.id, invite.id), gt(invites.expiresAt, DB_NOW)))
        .returning({ id: invites.id });
      if (spent.length === 0) throw inviteExpiredWhileWaiting.abort();
      await insertInviteTaken(tx, input, invite);
      const { expiresAt } = await insertWebSession(tx, {
        ...input.session,
        userId: input.newUserId,
        loginMethodId: input.newLoginMethodId,
      });
      return {
        outcome: "signed_in",
        via: "invite",
        userId: input.newUserId,
        workspaceId: invite.workspaceId,
        role,
        expiresAt,
      };
    })
    .catch((error: unknown) => {
      // Thrown, not returned: the account made above goes with the rollback.
      if (inviteExpiredWhileWaiting.caught(error))
        return { outcome: "invite_gone" };
      throw error;
    });
}

/** Rows a login cookie can no longer resolve to stay this long, then go. */
export const EXPIRED_WEB_SESSION_KEEP_DAYS = 30;

/**
 * Deletes up to `limit` web sessions that expired more than
 * EXPIRED_WEB_SESSION_KEEP_DAYS ago; a dry run counts them. Invites and
 * password resets are not touched.
 */
export async function deleteExpiredWebSessions(
  db: Database,
  input: { limit: number; dryRun: boolean },
): Promise<number> {
  const expired = sql`
    SELECT id FROM ${webSessions}
    WHERE expires_at < statement_timestamp()
      - make_interval(days => ${EXPIRED_WEB_SESSION_KEEP_DAYS}::int)
    ORDER BY expires_at
    LIMIT ${input.limit}`;
  const result = await db.execute(
    input.dryRun
      ? expired
      : sql`DELETE FROM ${webSessions} WHERE id IN (${expired} FOR UPDATE SKIP LOCKED) RETURNING id`,
  );
  return rowsOf<{ id: string }>(result).length;
}

export async function setUserLocale(
  db: Database,
  userId: string,
  locale: UserLocale,
): Promise<void> {
  await db.update(users).set({ locale }).where(eq(users.id, userId));
}
