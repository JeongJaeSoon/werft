import type { WebSessionId } from "@werft-ai/contracts";
import type { LoginSession } from "@werft-ai/platform";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { loginMethods, loginProviders, webSessions } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

// A person's own sign-ins. Every statement names the user as well as the
// session, so a session id alone never reaches somebody else's session.

const liveOf = (userId: string) =>
  and(
    eq(webSessions.userId, userId),
    isNull(webSessions.revokedAt),
    gt(webSessions.expiresAt, DB_NOW),
  );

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
      expiresAt: webSessions.expiresAt,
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
    await wakeRevokedWebSessions(
      tx,
      rows.map((row) => row.id),
    );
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
    await wakeRevokedWebSessions(
      tx,
      rows.map((row) => row.id),
    );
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
    await wakeRevokedWebSessions(
      tx,
      rows.map((row) => row.id),
    );
  });
}
