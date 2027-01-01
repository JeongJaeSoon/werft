import {
  type CreatePasswordInput,
  type CreatePasswordResult,
  type LinkLoginMethodInput,
  type LinkLoginMethodResult,
  type LoginMethodStore,
  type LoginMethodsRecord,
  roleHolds,
  type UnlinkLoginMethodInput,
  type UnlinkLoginMethodResult,
} from "@werft-ai/platform";
import { and, asc, eq, getTableColumns, gt, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  invites,
  loginMethods,
  loginProviders,
  loginSettings,
  userPhotos,
  users,
  webSessions,
} from "../schema.ts";
import { deletedBy, notDeleted } from "../soft-delete.ts";
import { connected } from "./company-accounts.ts";
import { lockSubjectAndProvider, signUpWithInvite } from "./identity.ts";
import {
  confirmsPerson,
  emergencyLoginOf,
  lockLoginSettings,
  moveEmergencyLogin,
  passwordOpenTo,
  provenReceipts,
  userWorkspaceReceipt,
  writeUserWorkspaceReceipt,
} from "./login-settings.ts";
import { inviteStands, isPrimaryOwner, lockedRole } from "./people-locks.ts";
import { loginMethodChanges } from "./primary-owner.ts";
import { deletePhotoFrom } from "./profiles.ts";
import {
  linkProofHolds,
  onceProven,
  reauthMethod,
  reauthReceiptId,
} from "./reauth.ts";
import { standingOf } from "./sign-in-ways.ts";
import { passSignIn, signInLeftBy } from "./successions.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

/**
 * Links the external account to the user of the session the link was started
 * from. The provider's word is who the account is; its address is not read.
 * Locks run subject, provider row, user, login methods.
 */
async function linkLoginMethod(
  db: Database,
  input: LinkLoginMethodInput,
): Promise<LinkLoginMethodResult> {
  return db.transaction(async (tx) => {
    if (!(await lockSubjectAndProvider(tx, "oidc", input))) {
      return { outcome: "provider_off" };
    }
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, input.userId), isNull(users.disabledAt)))
      .for("update");
    // Under the user lock: a sign-out or a revoke that landed while the
    // person was at the provider ends the link with it.
    const live =
      user !== undefined &&
      (await tx.$count(
        webSessions,
        and(
          eq(webSessions.id, input.sessionId),
          eq(webSessions.userId, input.userId),
          isNull(webSessions.revokedAt),
          gt(webSessions.expiresAt, DB_NOW),
        ),
      )) > 0;
    if (!live) return { outcome: "session_gone" };
    const held = await linkProofHolds(
      tx,
      input.userId,
      input.proof,
      provenReceipts.receiptExists,
    );
    if (held.refusal) return { outcome: held.refusal };
    const { confirmed } = held;
    const from = await signInLeftBy(tx, input, input.userId);
    const [taken] = await tx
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
    if (taken && from === null) return { outcome: "already_linked" };
    const [sameIssuer] = await tx
      .select({ id: loginMethods.id })
      .from(loginMethods)
      .where(
        and(
          eq(loginMethods.userId, input.userId),
          eq(loginMethods.kind, "oidc"),
          eq(loginMethods.issuer, input.issuer),
          notDeleted(loginMethods),
        ),
      );
    if (sameIssuer) return { outcome: "issuer_linked" };
    if (from !== null) await passSignIn(tx, from, input, input.userId);
    await connected(tx, input, input.userId);
    await tx.insert(loginMethods).values({
      id: input.newLoginMethodId,
      userId: input.userId,
      kind: "oidc",
      issuer: input.issuer,
      subject: input.subject,
      accountId: input.accountId,
      emailAtLink: input.vouchedEmail,
      confirmed,
    });
    const confirmedWith =
      input.proof.kind === "provider" ? "provider" : "password";
    await writeUserWorkspaceReceipt(
      tx,
      { ...input, receiptId: reauthReceiptId(input.proof) },
      "link_login_method",
      {
        login_method_id: input.newLoginMethodId,
        provider_id: input.provider.id,
        issuer: input.issuer,
        confirmed_with: confirmed ? confirmedWith : null,
      },
    );
    return {
      outcome: "linked",
      loginMethodId: input.newLoginMethodId,
      confirmed,
    };
  });
}

/** Locks run settings, user, membership, login methods. */
async function createPassword(
  db: Database,
  input: CreatePasswordInput,
): Promise<CreatePasswordResult> {
  const { userId, workspaceId } = input;
  return db.transaction(async (tx) => {
    const settings = await lockLoginSettings(tx, "update");
    const [user] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.disabledAt)))
      .for("update");
    if (!user) return { outcome: "sender_changed" };
    // Only whoever may come to hold the sign-in that stays open while
    // passwords are closed.
    const role = await lockedRole(tx, workspaceId, userId);
    if (!roleHolds(role, "workspace.manage")) {
      return { outcome: "not_owner" };
    }
    return onceProven(tx, input, provenReceipts, async () => {
      if (user.passwordHash !== null) {
        return { outcome: "has_password" as const, receipt: null };
      }
      await tx
        .update(users)
        .set({ passwordHash: input.passwordHash })
        .where(eq(users.id, userId));
      await tx.insert(loginMethods).values({
        id: input.newLoginMethodId,
        userId,
        kind: "password",
        confirmed: true,
      });
      // The one an upgrade found named signs in with theirs until now.
      const moved = (await isPrimaryOwner(tx, userId, workspaceId))
        ? await moveEmergencyLogin(tx, settings, userId)
        : null;
      return {
        outcome: "created" as const,
        receipt: userWorkspaceReceipt(input, "link_login_method", {
          login_method_id: input.newLoginMethodId,
          kind: "password",
          confirmed_with: "provider",
          ...(moved && { emergency_login_before: moved.from }),
        }),
      };
    });
  });
}

/** Whether a method is one its user can sign in with now. */
const usable = (
  method: { kind: string; issuer: string | null },
  hasPassword: boolean,
  enabledIssuers: ReadonlySet<string>,
) =>
  method.kind === "password"
    ? hasPassword
    : method.issuer !== null && enabledIssuers.has(method.issuer);

async function listLoginMethods(
  db: Database,
  userId: string,
  sessionId: string,
): Promise<LoginMethodsRecord> {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId));
  const providers = await db
    .select({
      id: loginProviders.id,
      displayName: loginProviders.displayName,
      issuer: loginProviders.issuer,
      enabled: loginProviders.enabled,
    })
    .from(loginProviders)
    .where(notDeleted(loginProviders))
    .orderBy(asc(loginProviders.displayName), asc(loginProviders.id));
  const rows = await db
    .select({
      ...getTableColumns(loginMethods),
      confirmed: confirmsPerson(db),
      standing: standingOf,
      current: sql<boolean>`${webSessions.id} IS NOT NULL`,
    })
    .from(loginMethods)
    .leftJoin(
      webSessions,
      and(
        eq(webSessions.id, sessionId),
        eq(webSessions.userId, userId),
        eq(webSessions.loginMethodId, loginMethods.id),
      ),
    )
    .where(and(eq(loginMethods.userId, userId), notDeleted(loginMethods)))
    .orderBy(asc(loginMethods.createdAt), asc(loginMethods.id));
  const [photo] = await db
    .select({ loginMethodId: userPhotos.loginMethodId })
    .from(userPhotos)
    .where(eq(userPhotos.userId, userId));
  const byIssuer = new Map(providers.map((row) => [row.issuer, row]));
  const enabledIssuers = new Set(
    providers.filter((row) => row.enabled).map((row) => row.issuer),
  );
  const linkedIssuers = new Set(rows.map((row) => row.issuer));
  const [settings] = await db
    .select({
      passwordLogin: loginSettings.passwordLogin,
      emergencyLoginUserId: loginSettings.emergencyLoginUserId,
    })
    .from(loginSettings);
  const hasPassword =
    user?.passwordHash != null &&
    settings !== undefined &&
    passwordOpenTo(settings, userId);
  return {
    methods: rows.map((row) => {
      const provider = row.issuer === null ? null : byIssuer.get(row.issuer);
      return {
        id: row.id,
        kind: row.kind,
        provider: provider
          ? {
              id: provider.id,
              displayName: provider.displayName,
              enabled: provider.enabled,
            }
          : null,
        issuer: row.issuer,
        emailAtLink: row.emailAtLink,
        createdAt: row.createdAt,
        lastLoginAt: row.lastLoginAt,
        usable:
          row.standing !== "gone" && usable(row, hasPassword, enabledIssuers),
        confirmed: row.confirmed,
        current: row.current,
        photoSource: row.id === photo?.loginMethodId,
      };
    }),
    linkable: providers
      .filter((row) => row.enabled && !linkedIssuers.has(row.issuer))
      .map((row) => ({ id: row.id, displayName: row.displayName })),
  };
}

/**
 * Removes one of the user's ways to sign in, unless none they could use would
 * be left. The sessions made with it end in the same transaction, and a
 * password goes with its method: a password sign-in reads the hash, not the
 * method row.
 *
 * Only for the session that asks, read again under the user lock and once
 * more after the last wait: still live, and still within the age a change
 * is allowed from.
 *
 * The providers that are on are held FOR SHARE first (provider rows come before
 * the user row), so the count of what is left cannot be undone by a provider
 * being turned off while this runs. The user row is the line a sign-in with the
 * method stands in: it comes first and this ends its session, or it comes
 * second and finds no method.
 */
async function unlinkLoginMethod(
  db: Database,
  input: UnlinkLoginMethodInput,
): Promise<UnlinkLoginMethodResult> {
  return db.transaction(async (tx) => {
    // Ahead of the provider rows. Closing passwords and handing the
    // workspace over wait for this; this counts by what they left.
    const settings = await lockLoginSettings(tx, "share");
    const on = await tx
      .select({ issuer: loginProviders.issuer })
      .from(loginProviders)
      .where(and(eq(loginProviders.enabled, true), notDeleted(loginProviders)))
      .for("share");
    const [user] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(and(eq(users.id, input.userId), isNull(users.disabledAt)))
      .for("update");
    // Under the user lock: a password reset or a sign-out everywhere that
    // held it first has ended the session this was asked from, and what it
    // set must not be undone by a request made before it.
    const asking = user && (await liveSession(tx, input));
    if (!user || !asking) return { outcome: "session_gone" };
    if (!asking.fresh) return { outcome: "session_too_old" };
    const methods = await tx
      .select({
        id: loginMethods.id,
        kind: loginMethods.kind,
        issuer: loginMethods.issuer,
        confirmed: confirmsPerson(tx),
        standing: standingOf,
      })
      .from(loginMethods)
      .where(
        and(eq(loginMethods.userId, input.userId), notDeleted(loginMethods)),
      )
      .for("update");
    const target = methods.find((method) => method.id === input.loginMethodId);
    if (!target) return { outcome: "not_found" };
    // Whoever signed in with a way nobody confirmed may take that one away,
    // and none of the ways the person had.
    const askedWith = methods.find(
      (method) => method.id === asking.loginMethodId,
    );
    if (target.id !== askedWith?.id && !askedWith?.confirmed) {
      return { outcome: "method_unconfirmed" };
    }
    if (
      target.kind === "password" &&
      emergencyLoginOf(settings) === input.userId
    ) {
      return { outcome: "emergency_login" };
    }
    const enabledIssuers = new Set(on.map((row) => row.issuer));
    const left = methods.filter(
      (method) =>
        method.id !== target.id &&
        // One that may be gone is no way to leave somebody with.
        method.standing === "works" &&
        usable(
          method,
          user.passwordHash !== null && passwordOpenTo(settings, input.userId),
          enabledIssuers,
        ),
    );
    if (left.length === 0) return { outcome: "last_method" };
    // The sessions this ends, locked ahead of the last look at the asking
    // one: a renewal or a sign-out can hold one of them, and that wait is
    // the last one here. What is written below waits for nothing.
    await tx
      .select({ id: webSessions.id })
      .from(webSessions)
      .where(
        and(
          eq(webSessions.loginMethodId, target.id),
          isNull(webSessions.revokedAt),
        ),
      )
      .for("update");
    const still = await liveSession(tx, input);
    if (!still) return { outcome: "session_gone" };
    if (!still.fresh) return { outcome: "session_too_old" };
    const revoked = await tx
      .update(webSessions)
      .set({ revokedAt: DB_NOW })
      .where(
        and(
          eq(webSessions.loginMethodId, target.id),
          isNull(webSessions.revokedAt),
        ),
      )
      .returning({ id: webSessions.id });
    await wakeRevokedWebSessions(tx, revoked);
    if (target.kind === "password") {
      await tx
        .update(users)
        .set({ passwordHash: null })
        .where(eq(users.id, input.userId));
    }
    await tx
      .update(loginMethods)
      .set(deletedBy(input.userId))
      .where(eq(loginMethods.id, target.id));
    await deletePhotoFrom(tx, target.id);
    await writeUserWorkspaceReceipt(tx, input, "unlink_login_method", {
      login_method_id: target.id,
      kind: target.kind,
      issuer: target.issuer,
      sessions_revoked: revoked.length,
    });
    return { outcome: "unlinked", sessionsRevoked: revoked.length };
  });
}

/**
 * The user's own live session: what it was signed in with, and whether it is
 * no older than asked.
 */
async function liveSession(
  db: Database,
  input: { sessionId: string; userId: string; maxAgeMs: number },
): Promise<{ fresh: boolean; loginMethodId: string | null } | undefined> {
  const [row] = await db
    .select({
      loginMethodId: webSessions.loginMethodId,
      fresh: sql<boolean>`${webSessions.createdAt} >= ${DB_NOW} - ${input.maxAgeMs}::double precision * interval '1 millisecond'`,
    })
    .from(webSessions)
    .where(
      and(
        eq(webSessions.id, input.sessionId),
        eq(webSessions.userId, input.userId),
        isNull(webSessions.revokedAt),
        gt(webSessions.expiresAt, DB_NOW),
      ),
    );
  return row;
}

async function sessionIsFresh(
  db: Database,
  input: { sessionId: string; userId: string; maxAgeMs: number },
): Promise<boolean> {
  return (await liveSession(db, input))?.fresh === true;
}

async function inviteForSignUp(
  db: Database,
  tokenHash: Uint8Array,
): ReturnType<LoginMethodStore["inviteForSignUp"]> {
  const [row] = await db
    .select({
      id: invites.id,
      workspaceId: invites.workspaceId,
      invitedBy: invites.invitedBy,
      email: invites.email,
      acceptedAt: invites.acceptedAt,
      revokedAt: invites.revokedAt,
      live: sql<boolean>`${invites.expiresAt} > ${DB_NOW}`,
    })
    .from(invites)
    .where(eq(invites.tokenHash, tokenHash));
  if (!row) return { outcome: "unknown" };
  if (row.acceptedAt !== null) return { outcome: "used" };
  if (row.revokedAt !== null || !row.live || !(await inviteStands(db, row))) {
    return { outcome: "expired" };
  }
  return { outcome: "pending", inviteId: row.id };
}

export function createPostgresLoginMethodStore(db: Database): LoginMethodStore {
  return {
    inviteForSignUp: (tokenHash) => inviteForSignUp(db, tokenHash),
    signUpWithInvite: (input) => signUpWithInvite(db, input),
    sessionIsFresh: (input) => sessionIsFresh(db, input),
    reauthMethod: (input) => reauthMethod(db, input),
    linkProofRefusal: async ({ userId, proof }) =>
      (await linkProofHolds(db, userId, proof, provenReceipts.receiptExists))
        .refusal,
    link: (input) => linkLoginMethod(db, input),
    createPassword: (input) => createPassword(db, input),
    list: (userId, sessionId) => listLoginMethods(db, userId, sessionId),
    unlink: (input) => unlinkLoginMethod(db, input),
    changes: (workspaceId, userId, since) =>
      loginMethodChanges(db, workspaceId, userId, since),
  };
}
