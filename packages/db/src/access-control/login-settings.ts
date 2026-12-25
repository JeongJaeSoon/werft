import { randomUUID } from "node:crypto";
import {
  API_KEY_APPLY_GRACE_DAYS,
  isWorkspaceManager,
  parseRequestId,
  type ReceiptOperation,
} from "@werft-ai/contracts";
import type {
  LoginSettingsRecord,
  LoginSettingsStore,
  PasswordLogin,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  apiKeys,
  loginMethods,
  loginProviders,
  loginSettings,
  memberships,
  users,
  webSessions,
} from "../schema.ts";
import {
  insertRequestReceipt,
  insertSystemReceipt,
  receiptExists,
  receiptsWrittenWith,
  secretOwnerWorkspace,
} from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { holdPrimaryOwner } from "./people-locks.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

const olderMembership = alias(memberships, "older_membership");

/** How many admins the emergency admin's change offers at most. */
export const EMERGENCY_ADMIN_CANDIDATES = 100;

export type LockedLoginSettings = {
  passwordLogin: PasswordLogin;
  emergencyAdminUserId: string | null;
};

/**
 * The settings row, locked ahead of every provider, user, membership and
 * session row the transaction touches. `share` for a change that only depends
 * on the settings, `update` for one that changes them or what they rest on.
 * Everything that could take the emergency admin's password or ownership away
 * takes this first, so those who hold it for update need no lock on that
 * person's rows.
 */
export async function lockLoginSettings(
  tx: Database,
  strength: "share" | "update",
): Promise<LockedLoginSettings> {
  const [row] = await tx
    .select({
      passwordLogin: loginSettings.passwordLogin,
      emergencyAdminUserId: loginSettings.emergencyAdminUserId,
    })
    .from(loginSettings)
    .for(strength);
  if (!row) throw new Error("login_settings has no row");
  return row;
}

/**
 * Whether a password sign-in is open to this user: to everyone while
 * passwords are on, to the emergency admin alone otherwise.
 */
export const passwordOpenTo = (
  settings: LockedLoginSettings,
  userId: string,
): boolean =>
  settings.passwordLogin === "on" || settings.emergencyAdminUserId === userId;

/**
 * Whether the user is an admin who can sign in with a password: account and
 * membership on, a password set.
 */
async function adminWithPassword(
  db: Database,
  userId: string,
  workspaceId?: string,
): Promise<boolean> {
  const admin = await adminBySignIn(db, userId);
  if (!admin?.hasPassword) return false;
  return workspaceId === undefined || admin.workspaceId === workspaceId;
}

/**
 * The workspace a sign-in makes this user an admin of, or null. A session
 * acts through the oldest live membership (findLiveMembership), so an admin
 * membership behind an older one gives nobody an admin's powers: whoever is
 * to recover the installation must be an admin by this rule.
 */
export async function adminBySignIn(
  db: Database,
  userId: string,
): Promise<{ workspaceId: string; hasPassword: boolean } | null> {
  const [first] = await db
    .select({
      workspaceId: memberships.workspaceId,
      role: memberships.role,
      hasPassword: sql<boolean>`${users.passwordHash} IS NOT NULL`,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.userId, userId),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    )
    .orderBy(asc(memberships.createdAt), asc(memberships.workspaceId))
    .limit(1);
  return first !== undefined && isWorkspaceManager(first.role)
    ? { workspaceId: first.workspaceId, hasPassword: first.hasPassword }
    : null;
}

/**
 * Whether the user's sign-in stays where it lands once their membership of
 * `workspaceId`, now off, is on again with `role`. A membership older than
 * the one they sign in through takes its place (adminBySignIn), so one that
 * is not an admin's does not come back to the emergency admin.
 */
export async function keepsAdminSignIn(
  db: Database,
  userId: string,
  revived: { workspaceId: string; role: string },
): Promise<boolean> {
  const [landing] = await db
    .select({ workspaceId: memberships.workspaceId })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        or(
          isNull(memberships.disabledAt),
          eq(memberships.workspaceId, revived.workspaceId),
        ),
      ),
    )
    .orderBy(asc(memberships.createdAt), asc(memberships.workspaceId))
    .limit(1);
  return (
    landing?.workspaceId !== revived.workspaceId ||
    isWorkspaceManager(revived.role)
  );
}

/** The providers that are on, held so none goes off under the caller. */
const enabledIssuers = async (tx: Database): Promise<string[]> =>
  (
    await tx
      .select({ issuer: loginProviders.issuer })
      .from(loginProviders)
      .where(and(eq(loginProviders.enabled, true), notDeleted(loginProviders)))
      .for("share")
  ).map((row) => row.issuer);

/** Whether the user has an account of a provider that is on. */
async function signsInThroughProvider(
  tx: Database,
  userId: string,
  issuers: string[],
): Promise<boolean> {
  if (issuers.length === 0) return false;
  const [row] = await tx
    .select({ id: loginMethods.id })
    .from(loginMethods)
    .where(
      and(
        eq(loginMethods.userId, userId),
        eq(loginMethods.kind, "oidc"),
        inArray(loginMethods.issuer, issuers),
        notDeleted(loginMethods),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Ends the live password sessions of everyone but `keep`, or of `only`. A
 * session with no method recorded was made with a password before sessions
 * recorded one.
 */
export async function revokePasswordSessions(
  tx: Database,
  who: { keep: string } | { only: string },
): Promise<number> {
  const revoked = await tx
    .update(webSessions)
    .set({ revokedAt: DB_NOW })
    .where(
      and(
        isNull(webSessions.revokedAt),
        "keep" in who
          ? ne(webSessions.userId, who.keep)
          : eq(webSessions.userId, who.only),
        or(
          isNull(webSessions.loginMethodId),
          inArray(
            webSessions.loginMethodId,
            tx
              .select({ id: loginMethods.id })
              .from(loginMethods)
              .where(
                and(
                  eq(loginMethods.kind, "password"),
                  notDeleted(loginMethods),
                ),
              ),
          ),
        ),
      ),
    )
    .returning({ id: webSessions.id });
  await wakeRevokedWebSessions(tx, revoked);
  return revoked.length;
}

/**
 * The receipt of a change a signed-in person made to how people sign in. The
 * workspace is its target: a change to a person's own login methods has the
 * person as its actor, and a receipt has no target kind for one.
 */
export async function writeUserWorkspaceReceipt(
  tx: Database,
  audit: {
    userId: string;
    workspaceId: string;
    receiptId: string;
    requestId: string;
  },
  operation: ReceiptOperation,
  result: Record<string, unknown>,
): Promise<void> {
  await insertRequestReceipt(tx, {
    id: audit.receiptId,
    ownerId: audit.workspaceId,
    requestId: parseRequestId(audit.requestId),
    operation,
    targetRef: {
      resource: { kind: "workspace", id: audit.workspaceId },
      workspace_id: audit.workspaceId,
    },
    status: "succeeded",
    result,
    actor: {
      principal: { kind: "user", id: audit.userId },
      actor_user_id: audit.userId,
      agent_id: null,
    },
  });
}

/** Whether such a receipt was written under this id. */
export const userWorkspaceReceiptExists = (tx: Database, id: string) =>
  receiptExists(tx, id);

/**
 * Whether a way to sign in confirms its person. A row that does not say does,
 * unless it was connected to an account there was: whoever wrote the receipt
 * of such a link and no answer here had not asked (no `confirmed_with`).
 */
export const confirmsPerson = (db: Database) => {
  const linked = receiptsWrittenWith(db, {
    ownerIds: sql`(SELECT w.id::text FROM workspaces w)`,
    createdAt: sql`"login_methods"."created_at"`,
    operation: "link_login_method",
    result: sql`jsonb_build_object('login_method_id', "login_methods"."id")`,
  });
  return sql<boolean>`coalesce(${loginMethods.confirmed}, ${notExists(linked)})`;
};

async function recordOf(
  db: Database,
  settings: LockedLoginSettings,
): Promise<LoginSettingsRecord> {
  const adminId = settings.emergencyAdminUserId;
  const [admin] =
    adminId === null
      ? []
      : await db
          .select({ email: users.email, displayName: users.displayName })
          .from(users)
          .where(eq(users.id, adminId));
  return {
    passwordLogin: settings.passwordLogin,
    emergencyAdmin:
      adminId !== null && admin
        ? {
            userId: adminId,
            ...admin,
            eligible: await adminWithPassword(db, adminId),
          }
        : null,
    enabledProviders: await db.$count(
      loginProviders,
      and(eq(loginProviders.enabled, true), notDeleted(loginProviders)),
    ),
  };
}

/**
 * The receipt of a change the operator CLI made. It has no actor: a receipt's
 * actor is a principal, and whoever runs the CLI is whoever holds the database.
 */
export async function writeOperatorReceipt(
  tx: Database,
  operation: ReceiptOperation,
  result: Record<string, unknown>,
): Promise<void> {
  const workspaceId = await secretOwnerWorkspace(tx);
  if (workspaceId === null) {
    throw new Error("no workspace to keep the receipt under");
  }
  await insertSystemReceipt(tx, {
    id: randomUUID(),
    ownerId: workspaceId,
    requestId: null,
    operation,
    targetRef: {
      resource: { kind: "workspace", id: workspaceId },
      workspace_id: workspaceId,
    },
    status: "succeeded",
    result: { ...result, by: "operator_cli" },
  });
}

/** For a caller that holds the settings for update and found them closed. */
export async function openPasswordsAsOperator(tx: Database): Promise<void> {
  await tx
    .update(loginSettings)
    .set({ passwordLogin: "on", updatedAt: DB_NOW });
  await writeOperatorReceipt(tx, "set_password_login", {
    password_login: "on",
    sessions_revoked: 0,
  });
}

/** Opens password sign-in to everyone again, from the operator CLI. */
export async function enablePasswordLoginAsOperator(
  db: Database,
): Promise<{ outcome: "changed" | "unchanged" }> {
  return db.transaction(async (tx) => {
    const settings = await lockLoginSettings(tx, "update");
    if (settings.passwordLogin === "on") return { outcome: "unchanged" };
    await openPasswordsAsOperator(tx);
    return { outcome: "changed" };
  });
}

/** The row's lifetime columns under the names the API gives them. */
const lifetimeColumns = {
  web_session_max_days: loginSettings.webSessionMaxDays,
  personal_key_max_days: loginSettings.personalKeyMaxDays,
  agent_key_max_days: loginSettings.agentKeyMaxDays,
  operator_key_max_days: loginSettings.operatorKeyMaxDays,
  org_admin_key_max_days: loginSettings.orgAdminKeyMaxDays,
};

type AppliedKind = "personal" | "agent";

/** The kinds whose keys an apply moves: those with a maximum. */
function kindsWithMaximum(row: {
  personal: number | null;
  agent: number | null;
}): AppliedKind[] {
  return (["personal", "agent"] as const).filter((kind) => row[kind] !== null);
}

/** The live keys of a workspace with no expiry, of the kinds given. */
const keysWithoutExpiry = (workspaceId: string, kinds: AppliedKind[]) =>
  and(
    eq(apiKeys.workspaceId, workspaceId),
    inArray(apiKeys.kind, kinds),
    isNull(apiKeys.expiresAt),
    isNull(apiKeys.revokedAt),
  );

export function createPostgresLoginSettingsStore(
  db: Database,
): LoginSettingsStore {
  return {
    async read() {
      const [row] = await db
        .select({
          passwordLogin: loginSettings.passwordLogin,
          emergencyAdminUserId: loginSettings.emergencyAdminUserId,
        })
        .from(loginSettings);
      if (!row) throw new Error("login_settings has no row");
      return recordOf(db, row);
    },

    emergencyAdminCandidates(workspaceId) {
      // adminWithPassword as one query, so the cap counts people the naming
      // takes and not admins it would refuse: no older live membership
      // means this one is where their sign-in lands (adminBySignIn).
      return db
        .select({
          userId: users.id,
          email: users.email,
          displayName: users.displayName,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.role, "admin"),
            isNull(memberships.disabledAt),
            isNull(users.disabledAt),
            isNotNull(users.passwordHash),
            notExists(
              db
                .select({ one: sql`1` })
                .from(olderMembership)
                .where(
                  and(
                    eq(olderMembership.userId, memberships.userId),
                    isNull(olderMembership.disabledAt),
                    sql`(${olderMembership.createdAt}, ${olderMembership.workspaceId}) < (${memberships.createdAt}, ${memberships.workspaceId})`,
                  ),
                ),
            ),
          ),
        )
        .orderBy(asc(memberships.createdAt), asc(memberships.userId))
        .limit(EMERGENCY_ADMIN_CANDIDATES);
    },

    hasProviderAccount(userId) {
      return db.transaction(async (tx) =>
        signsInThroughProvider(tx, userId, await enabledIssuers(tx)),
      );
    },

    setPasswordLogin({ value, audit }) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, audit);
        const settings = await lockLoginSettings(tx, "update");
        if (settings.passwordLogin === value) {
          return {
            outcome: "unchanged" as const,
            settings: await recordOf(tx, settings),
          };
        }
        let sessionsRevoked = 0;
        if (value === "emergency_only") {
          const issuers = await enabledIssuers(tx);
          if (issuers.length === 0) return { outcome: "no_provider" as const };
          const admin = settings.emergencyAdminUserId;
          if (admin === null || !(await adminWithPassword(tx, admin))) {
            return { outcome: "no_emergency_admin" as const };
          }
          if (
            audit.userId !== admin &&
            !(await signsInThroughProvider(tx, audit.userId, issuers))
          ) {
            return { outcome: "locks_out_actor" as const };
          }
          // A password sign-in holds the settings for share until its
          // session is in, so none is missed here.
          sessionsRevoked = await revokePasswordSessions(tx, { keep: admin });
        }
        await tx
          .update(loginSettings)
          .set({ passwordLogin: value, updatedAt: DB_NOW });
        await writeUserWorkspaceReceipt(tx, audit, "set_password_login", {
          password_login: value,
          sessions_revoked: sessionsRevoked,
        });
        return {
          outcome: "changed" as const,
          settings: await recordOf(tx, { ...settings, passwordLogin: value }),
          sessionsRevoked,
        };
      });
    },

    setEmergencyAdmin({ userId, audit }) {
      return db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, audit);
        const settings = await lockLoginSettings(tx, "update");
        const previous = settings.emergencyAdminUserId;
        if (previous === userId) {
          return {
            outcome: "unchanged" as const,
            settings: await recordOf(tx, settings),
          };
        }
        if (!(await adminWithPassword(tx, userId, audit.workspaceId))) {
          return { outcome: "not_eligible" as const };
        }
        let sessionsRevoked = 0;
        if (settings.passwordLogin === "emergency_only" && previous !== null) {
          // The one who was the emergency admin is now like everyone else:
          // their password sessions end, and the admin asking must still
          // have a way back in.
          if (
            audit.userId !== userId &&
            !(await signsInThroughProvider(
              tx,
              audit.userId,
              await enabledIssuers(tx),
            ))
          ) {
            return { outcome: "locks_out_actor" as const };
          }
          sessionsRevoked = await revokePasswordSessions(tx, {
            only: previous,
          });
        }
        await tx
          .update(loginSettings)
          .set({ emergencyAdminUserId: userId, updatedAt: DB_NOW });
        await writeUserWorkspaceReceipt(tx, audit, "set_emergency_admin", {
          user_id: userId,
          previous_user_id: previous,
          sessions_revoked: sessionsRevoked,
        });
        return {
          outcome: "changed" as const,
          settings: await recordOf(tx, {
            ...settings,
            emergencyAdminUserId: userId,
          }),
          sessionsRevoked,
        };
      });
    },

    async readCredentialLifetimes() {
      const [row] = await db.select(lifetimeColumns).from(loginSettings);
      if (!row) throw new Error("login_settings has no row");
      return row;
    },

    setCredentialLifetimes({ change, audit }) {
      return db.transaction(async (tx) => {
        const [before] = await tx
          .select(lifetimeColumns)
          .from(loginSettings)
          .for("update");
        // Only this row is written: a key keeps the expiry it was issued
        // with, and a sign-in is judged against the row when it is used.
        const [after] = await tx
          .update(loginSettings)
          .set({
            webSessionMaxDays: change.web_session_max_days,
            personalKeyMaxDays: change.personal_key_max_days,
            agentKeyMaxDays: change.agent_key_max_days,
            operatorKeyMaxDays: change.operator_key_max_days,
            orgAdminKeyMaxDays: change.org_admin_key_max_days,
            updatedAt: DB_NOW,
          })
          .returning(lifetimeColumns);
        if (!before || !after) throw new Error("login_settings has no row");
        await writeUserWorkspaceReceipt(tx, audit, "set_credential_lifetimes", {
          before,
          after,
        });
        return after;
      });
    },

    async previewCredentialLifetimeApply(workspaceId) {
      const [maximum] = await db
        .select({
          personal: loginSettings.personalKeyMaxDays,
          agent: loginSettings.agentKeyMaxDays,
        })
        .from(loginSettings);
      if (!maximum) throw new Error("login_settings has no row");
      const kinds = kindsWithMaximum(maximum);
      const rows =
        kinds.length === 0
          ? []
          : await db
              .select({
                kind: apiKeys.kind,
                count: sql<number>`count(*)::int`,
                lastUsedAt: sql`max(${apiKeys.lastUsedAt})`.mapWith(
                  apiKeys.lastUsedAt,
                ),
              })
              .from(apiKeys)
              .where(keysWithoutExpiry(workspaceId, kinds))
              .groupBy(apiKeys.kind);
      const of = (kind: AppliedKind) => {
        if (!kinds.includes(kind)) return null;
        const row = rows.find((found) => found.kind === kind);
        return {
          count: row?.count ?? 0,
          last_used_at: row?.lastUsedAt?.toISOString() ?? null,
        };
      };
      return {
        personal: of("personal"),
        agent: of("agent"),
        operator_without_expiry: await db.$count(
          apiKeys,
          and(
            eq(apiKeys.kind, "operator"),
            isNull(apiKeys.expiresAt),
            isNull(apiKeys.revokedAt),
          ),
        ),
      };
    },

    applyCredentialLifetimes(audit) {
      return db.transaction(async (tx) => {
        // Shared with a change of the lifetimes, which waits for this apply
        // or is seen by it.
        const [maximum] = await tx
          .select({
            personal: loginSettings.personalKeyMaxDays,
            agent: loginSettings.agentKeyMaxDays,
          })
          .from(loginSettings)
          .for("share");
        if (!maximum) throw new Error("login_settings has no row");
        const now = await dbNow(tx);
        const expiresAt = new Date(
          now.getTime() + API_KEY_APPLY_GRACE_DAYS * 86_400_000,
        );
        const kinds = kindsWithMaximum(maximum);
        const moved =
          kinds.length === 0
            ? []
            : await tx
                .update(apiKeys)
                .set({ expiresAt, lifetimeAppliedAt: now })
                .where(keysWithoutExpiry(audit.workspaceId, kinds))
                .returning({ kind: apiKeys.kind });
        const counts = {
          personal: moved.filter((key) => key.kind === "personal").length,
          agent: moved.filter((key) => key.kind === "agent").length,
        };
        if (moved.length > 0) {
          await writeUserWorkspaceReceipt(
            tx,
            audit,
            "apply_credential_lifetimes",
            { ...counts, expires_at: expiresAt.toISOString() },
          );
        }
        return {
          ...counts,
          expires_at: expiresAt.toISOString(),
          receipt_id: moved.length > 0 ? audit.receiptId : null,
        };
      });
    },
  };
}
