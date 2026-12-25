import type { WebSessionId } from "@werft-ai/contracts";
import type {
  LoginSession,
  MembershipRole,
  ResolvedWebSession,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginMethods,
  loginProviders,
  loginSettings,
  memberships,
  users,
  webSessions,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

// The installation's most days for a sign-in, null with no maximum. Read by
// every statement that judges a session, so a changed value holds at once.
const SIGN_IN_MAX_DAYS = sql<
  number | null
>`(SELECT ${loginSettings.webSessionMaxDays} FROM ${loginSettings})`;

/**
 * When a session ends: `ttlMs` from now, or its sign-in's maximum counted
 * from `signedInAt` when that comes first. Using the session slides the
 * first and never the second.
 */
export function webSessionExpiry(
  ttlMs: number,
  signedInAt: SQLWrapper = webSessions.createdAt,
) {
  // LEAST passes over a null: with no maximum only the sliding expiry is left.
  return sql<Date>`LEAST(${fromDbNow(ttlMs)}, ${signedInAt} + ${SIGN_IN_MAX_DAYS} * interval '1 day')`;
}

// The stored expiry is the sliding one as of the last renewal, which a
// maximum set since then may already be short of. Mapped as the column is:
// the driver hands a raw SQL timestamp back as text.
const endsAt =
  sql<Date>`LEAST(${webSessions.expiresAt}, ${webSessions.createdAt} + ${SIGN_IN_MAX_DAYS} * interval '1 day')`.mapWith(
    webSessions.expiresAt,
  );

const unexpired = gt(endsAt, DB_NOW);

// A person's own sign-ins. Every statement names the user as well as the
// session, so a session id alone never reaches somebody else's session.

export const liveOf = (userId: string) =>
  and(eq(webSessions.userId, userId), isNull(webSessions.revokedAt), unexpired);

/**
 * The cookie's session, its user and the user's live membership in one
 * query, all judged on the database clock: an expired or revoked session, one
 * older than the sign-in's maximum, a disabled account and a disabled
 * membership all come back null.
 *
 * A session that names no login method was made before sessions recorded
 * one, so nothing says how its user signed in. It stands only while the user
 * has no external login method, when it can only have been a password: a
 * session that may have come from a provider cannot be cut when that
 * provider is turned off, so it is not accepted at all.
 */
export async function resolveWebSession(
  db: Database,
  tokenHash: Uint8Array,
): Promise<ResolvedWebSession | null> {
  const [row] = await db
    .select({
      sessionId: webSessions.id,
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      locale: users.locale,
      workspaceId: memberships.workspaceId,
      role: memberships.role,
      expiresAt: endsAt,
      newSessionShareScope: memberships.newSessionShareScope,
    })
    .from(webSessions)
    .innerJoin(users, eq(users.id, webSessions.userId))
    .innerJoin(
      memberships,
      and(eq(memberships.userId, users.id), isNull(memberships.disabledAt)),
    )
    .where(
      and(
        eq(webSessions.tokenHash, tokenHash),
        isNull(webSessions.revokedAt),
        unexpired,
        isNull(users.disabledAt),
        or(
          isNotNull(webSessions.loginMethodId),
          sql`NOT EXISTS (
            SELECT 1 FROM ${loginMethods}
            WHERE ${loginMethods.userId} = ${users.id}
              AND ${loginMethods.kind} <> 'password'
              AND ${notDeleted(loginMethods)}
          )`,
        ),
      ),
    )
    .orderBy(asc(memberships.createdAt), asc(memberships.workspaceId))
    .limit(1);
  if (!row) return null;
  const { newSessionShareScope, ...rest } = row;
  return {
    ...rest,
    role: row.role as MembershipRole,
    ...(newSessionShareScope === null ? {} : { newSessionShareScope }),
  };
}

/**
 * Sliding expiry, never past the sign-in's maximum. Only rows whose last
 * touch is older than `renewAfterMs` are written, so a busy tab does not turn
 * every request into an UPDATE. Returns the new expiry when the row was
 * written, so the caller can move the cookie's own Expires with it; null
 * when nothing changed.
 */
export async function renewWebSession(
  db: Database,
  sessionId: string,
  ttlMs: number,
  renewAfterMs: number,
): Promise<Date | null> {
  const [row] = await db
    .update(webSessions)
    .set({ expiresAt: webSessionExpiry(ttlMs), lastSeenAt: DB_NOW })
    .where(
      and(
        eq(webSessions.id, sessionId),
        isNull(webSessions.revokedAt),
        or(
          isNull(webSessions.lastSeenAt),
          lt(
            webSessions.lastSeenAt,
            sql`clock_timestamp() - ${renewAfterMs}::double precision * interval '1 millisecond'`,
          ),
        ),
      ),
    )
    .returning({ expiresAt: webSessions.expiresAt });
  return row?.expiresAt ?? null;
}

export async function listLoginSessions(
  db: Database,
  userId: string,
): Promise<LoginSession[]> {
  const rows = await db
    .select({
      id: webSessions.id,
      userAgent: webSessions.userAgent,
      createdAt: webSessions.createdAt,
      lastSeenAt: webSessions.lastSeenAt,
      expiresAt: endsAt,
      methodKind: loginMethods.kind,
      providerName: loginProviders.displayName,
    })
    .from(webSessions)
    .leftJoin(loginMethods, eq(loginMethods.id, webSessions.loginMethodId))
    .leftJoin(
      loginProviders,
      and(
        eq(loginProviders.issuer, loginMethods.issuer),
        notDeleted(loginProviders),
      ),
    )
    .where(liveOf(userId))
    .orderBy(
      sql`${webSessions.lastSeenAt} DESC NULLS LAST`,
      desc(webSessions.createdAt),
      desc(webSessions.id),
    );
  return rows.map((row) => ({
    id: row.id as WebSessionId,
    userAgent: row.userAgent,
    loginMethod: row.methodKind
      ? { kind: row.methodKind, providerDisplayName: row.providerName }
      : null,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    expiresAt: row.expiresAt,
  }));
}

export async function revokeLoginSession(
  db: Database,
  userId: string,
  sessionId: WebSessionId,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(webSessions)
      .set({ revokedAt: DB_NOW })
      .where(and(eq(webSessions.id, sessionId), liveOf(userId)))
      .returning({ id: webSessions.id });
    await wakeRevokedWebSessions(tx, rows);
    return rows.length > 0;
  });
}

export async function revokeOtherLoginSessions(
  db: Database,
  userId: string,
  keep: WebSessionId,
): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(webSessions)
      .set({ revokedAt: DB_NOW })
      .where(and(ne(webSessions.id, keep), liveOf(userId)))
      .returning({ id: webSessions.id });
    await wakeRevokedWebSessions(tx, rows);
    return rows.length;
  });
}

/** Logout: the cookie's own session, found by its token. */
export async function revokeWebSession(
  db: Database,
  tokenHash: Uint8Array,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(webSessions)
      .set({ revokedAt: DB_NOW })
      .where(
        and(
          eq(webSessions.tokenHash, tokenHash),
          isNull(webSessions.revokedAt),
        ),
      )
      .returning({ id: webSessions.id });
    await wakeRevokedWebSessions(tx, rows);
  });
}
