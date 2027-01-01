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
  workspaces,
} from "../schema.ts";
import {
  insertRequestReceipt,
  insertRequestReceiptAs,
  insertSystemReceipt,
  receiptExists,
  receiptsWrittenWith,
  secretOwnerWorkspace,
} from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { holdAsTheyReturn } from "./company-accounts.ts";
import { BLOCK_OFF, signInBlocked } from "./member-blocks.ts";
import { holdPrimaryOwner } from "./people-locks.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

/**
 * Lifts a block with nobody acting, and writes its receipt: Slack said the
 * account is back, which lifts only what Slack did, or a password was set
 * through the operator's link. No key comes back with it.
 */
export async function liftBlockAsSystem(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  by: "slack" | "password_reset",
): Promise<void> {
  const lifted = await tx
    .update(memberships)
    .set(BLOCK_OFF)
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, userId),
        isNotNull(memberships.blockedAt),
        by === "slack" ? eq(memberships.blockedVia, "slack") : undefined,
      ),
    )
    .returning({ userId: memberships.userId });
  if (lifted.length === 0) return;
  await holdAsTheyReturn(tx, userId);
  await insertSystemReceipt(tx, {
    id: randomUUID(),
    ownerId: workspaceId,
    requestId: null,
    operation: "unblock_member",
    targetRef: { user_id: userId, workspace_id: workspaceId },
    status: "succeeded",
    result: { via: by },
  });
}

export type LockedLoginSettings = {
  passwordLogin: PasswordLogin;
  /** The column alone; ask `emergencyLoginOf`. */
  emergencyLoginUserId: string | null;
};

/**
 * The settings row, locked ahead of every provider, user, membership and
 * session row the transaction touches. `share` for a change that only depends
 * on the settings, `update` for one that changes them or what they rest on.
 * Everything that could take the password or the role away from whoever signs
 * in with one while passwords are closed takes this first, so those who hold
 * it for update need no lock on that person's rows.
 */
export async function lockLoginSettings(
  tx: Database,
  strength: "share" | "update",
): Promise<LockedLoginSettings> {
  const [row] = await tx
    .select({
      passwordLogin: loginSettings.passwordLogin,
      emergencyLoginUserId: loginSettings.emergencyLoginUserId,
    })
    .from(loginSettings)
    .for(strength);
  if (!row) throw new Error("login_settings has no row");
  return row;
}

/**
 * Who alone signs in with a password while passwords are closed; null while
 * they are open. That is the primary owner. An installation upgraded while
 * closed, whose primary owner had no password, keeps the one it had named
 * until they set one.
 */
export const emergencyLoginOf = (settings: LockedLoginSettings) =>
  settings.passwordLogin === "on" ? null : settings.emergencyLoginUserId;

/** Whether a password sign-in is open to this user. */
export const passwordOpenTo = (
  settings: LockedLoginSettings,
  userId: string,
): boolean =>
  settings.passwordLogin === "on" || emergencyLoginOf(settings) === userId;

/**
 * Whether the user is an owner who can sign in with a password: account and
 * membership on, a password set.
 */
export async function adminWithPassword(
  db: Database,
  userId: string,
  workspaceId?: string,
): Promise<boolean> {
  const admin = await adminBySignIn(db, userId);
  if (!admin?.hasPassword) return false;
  return workspaceId === undefined || admin.workspaceId === workspaceId;
}

/**
 * The workspace a sign-in makes this user an owner of, or null. A session
 * acts through the oldest live membership (findLiveMembership), so an owner
 * membership behind an older one gives nobody an owner's powers: whoever is
 * to recover the installation must be an owner by this rule.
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
 * is not an owner's does not come back to whoever signs in while passwords
 * are closed.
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

/** Whether a provider is on, held so it does not go off under the caller. */
const providerIsOn = async (tx: Database): Promise<boolean> =>
  (
    await tx
      .select({ id: loginProviders.id })
      .from(loginProviders)
      .where(and(eq(loginProviders.enabled, true), notDeleted(loginProviders)))
      .for("share")
  ).length > 0;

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
 * Passwords being closed, ends the password sessions of everyone but who still
 * signs in with one; how many. An upgrade moves that to the primary owner, and
 * the sessions of whoever had it are left for the next start.
 */
export function endOthersPasswordSessions(db: Database): Promise<number> {
  return db.transaction(async (tx) => {
    const keep = emergencyLoginOf(await lockLoginSettings(tx, "share"));
    return keep === null ? 0 : revokePasswordSessions(tx, { keep });
  });
}

/**
 * Passwords being closed, makes the primary owner the one who still signs in
 * with one: the password sessions of whoever did before end. For a caller that
 * holds the settings for update and knows they have a password. Null where
 * there was nothing to move.
 */
export async function moveEmergencyLogin(
  tx: Database,
  settings: LockedLoginSettings,
  toUserId: string,
): Promise<{ from: string; sessionsRevoked: number } | null> {
  const from = emergencyLoginOf(settings);
  if (from === null || from === toUserId) return null;
  await tx
    .update(loginSettings)
    .set({ emergencyLoginUserId: toUserId, updatedAt: DB_NOW });
  return {
    from,
    sessionsRevoked: await revokePasswordSessions(tx, { only: from }),
  };
}

/**
 * The receipt of a change a signed-in person made to how people sign in. The
 * workspace is its target: a change to a person's own login methods has the
 * person as its actor, and a receipt has no target kind for one.
 */
export const userWorkspaceReceipt = (
  audit: { userId: string; workspaceId: string; requestId: string },
  operation: ReceiptOperation,
  result: Record<string, unknown>,
) => ({
  ownerId: audit.workspaceId,
  requestId: parseRequestId(audit.requestId),
  operation,
  targetRef: {
    resource: { kind: "workspace" as const, id: audit.workspaceId },
    workspace_id: audit.workspaceId,
  },
  status: "succeeded" as const,
  result,
  actor: {
    principal: { kind: "user" as const, id: audit.userId },
    actor_user_id: audit.userId,
    agent_id: null,
  },
});

export async function writeUserWorkspaceReceipt(
  tx: Database,
  audit: Parameters<typeof userWorkspaceReceipt>[0] & { receiptId: string },
  operation: ReceiptOperation,
  result: Record<string, unknown>,
): Promise<void> {
  await insertRequestReceipt(tx, {
    id: audit.receiptId,
    ...userWorkspaceReceipt(audit, operation, result),
  });
}

/** How such a receipt is written once for a proof (`onceProven`). */
export const provenReceipts = { receiptExists, insertRequestReceiptAs };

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

/** The primary owner of the workspace the installation's own records are under. */
async function installationPrimaryOwner(db: Database): Promise<string | null> {
  const workspaceId = await secretOwnerWorkspace(db);
  if (workspaceId === null) return null;
  const [row] = await db
    .select({ userId: workspaces.primaryOwnerUserId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row?.userId ?? null;
}

async function recordOf(
  db: Database,
  settings: LockedLoginSettings,
): Promise<LoginSettingsRecord> {
  const primaryOwner = await installationPrimaryOwner(db);
  const userId = emergencyLoginOf(settings) ?? primaryOwner;
  const [person] =
    userId === null
      ? []
      : await db
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, userId));
  const blocked =
    primaryOwner !== null && (await signInBlocked(db, primaryOwner));
  return {
    passwordLogin: settings.passwordLogin,
    emergencyLogin: {
      userId,
      email: person?.email ?? null,
      ready:
        primaryOwner !== null &&
        passwordOpenTo(settings, primaryOwner) &&
        // A block leaves the one way in that closed passwords leave.
        (!blocked || emergencyLoginOf(settings) === primaryOwner) &&
        (await adminWithPassword(db, primaryOwner)),
      blocked,
    },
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
          emergencyLoginUserId: loginSettings.emergencyLoginUserId,
        })
        .from(loginSettings);
      if (!row) throw new Error("login_settings has no row");
      return recordOf(db, row);
    },

    setPasswordLogin({ value, audit }) {
      return db.transaction(async (tx) => {
        // The settings first, as a handover of the workspace takes them.
        const settings = await lockLoginSettings(tx, "update");
        await holdPrimaryOwner(tx, audit);
        if (settings.passwordLogin === value) {
          return {
            outcome: "unchanged" as const,
            settings: await recordOf(tx, settings),
          };
        }
        let sessionsRevoked = 0;
        const next = { ...settings, passwordLogin: value };
        if (value === "emergency_only") {
          if (!(await providerIsOn(tx))) {
            return { outcome: "no_provider" as const };
          }
          if (!(await adminWithPassword(tx, audit.userId, audit.workspaceId))) {
            return { outcome: "no_password" as const };
          }
          next.emergencyLoginUserId = audit.userId;
          // A password sign-in holds the settings for share until its
          // session is in, so none is missed here.
          sessionsRevoked = await revokePasswordSessions(tx, {
            keep: audit.userId,
          });
        }
        await tx.update(loginSettings).set({ ...next, updatedAt: DB_NOW });
        await writeUserWorkspaceReceipt(tx, audit, "set_password_login", {
          password_login: value,
          sessions_revoked: sessionsRevoked,
        });
        return {
          outcome: "changed" as const,
          settings: await recordOf(tx, next),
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
