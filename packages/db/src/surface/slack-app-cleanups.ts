import {
  SecretDecryptError,
  type SecretKey,
  type SecretSlot,
  type SurfaceAppCleanupStore,
  type SurfaceAppCleanupTry,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { slackAppCleanups, slackApps } from "../schema.ts";
import { deleteSecretInTx, readSecretInTx } from "../secrets/index.ts";
import { mergeReceiptResult } from "../sessions/index.ts";

/** Longer than the Slack calls of one try, each with its own timeout. */
const TRY_LEASE_MS = 5 * 60_000;

const botTokenSlot = (row: {
  workspaceId: string;
  slackAppId: string;
}): SecretSlot => ({
  workspaceId: row.workspaceId,
  owner: { kind: "slack_app", id: row.slackAppId },
  purpose: "slack_bot_token",
});

/**
 * The app's bot token, for its revoke. One sealed under another key never
 * opens here, so it is dropped: `unreadable` says so.
 */
async function takeBotToken(
  tx: Database,
  key: SecretKey,
  app: { workspaceId: string; slackAppId: string },
): Promise<{ botToken: string | null; unreadable: boolean }> {
  try {
    const botToken = await readSecretInTx(tx, key, botTokenSlot(app));
    return { botToken, unreadable: false };
  } catch (error) {
    if (!(error instanceof SecretDecryptError)) throw error;
    await deleteSecretInTx(tx, botTokenSlot(app));
    return { botToken: null, unreadable: true };
  }
}

/**
 * Stores what is left to do in Slack for an app closed in the caller's
 * transaction, its first try begun and the caller's to make.
 */
export async function bookSlackAppCleanup(
  tx: Database,
  key: SecretKey,
  app: {
    workspaceId: string;
    slackAppId: string;
    appId: string;
    maker: string | null;
    receiptId: string | null;
  },
): Promise<{ tried: SurfaceAppCleanupTry; botTokenUnreadable: boolean }> {
  const { botToken, unreadable } = await takeBotToken(tx, key, app);
  await tx.insert(slackAppCleanups).values({
    slackAppId: app.slackAppId,
    workspaceId: app.workspaceId,
    receiptId: app.receiptId,
    attempts: 1,
    nextAt: fromDbNow(TRY_LEASE_MS),
  });
  return {
    tried: {
      workspaceId: app.workspaceId,
      slackAppId: app.slackAppId,
      appId: app.appId,
      maker: app.maker,
      botToken,
      attempt: 1,
    },
    botTokenUnreadable: unreadable,
  };
}

/** The next try of a cleanup row the caller has locked. */
async function beginTry(
  tx: Database,
  key: SecretKey,
  row: { slackAppId: string; attempts: number; receiptId?: string },
): Promise<SurfaceAppCleanupTry> {
  const { slackAppId, attempts, ...receipt } = row;
  const attempt = attempts + 1;
  await tx
    .update(slackAppCleanups)
    .set({ attempts: attempt, nextAt: fromDbNow(TRY_LEASE_MS), ...receipt })
    .where(eq(slackAppCleanups.slackAppId, slackAppId));
  const [app] = await tx
    .select({
      workspaceId: slackApps.workspaceId,
      appId: slackApps.appId,
      maker: slackApps.createdByTokenUser,
    })
    .from(slackApps)
    .where(eq(slackApps.id, slackAppId));
  if (!app || app.appId === null) {
    throw new Error(`Slack app ${slackAppId} to clean up has no app id`);
  }
  const { botToken } = await takeBotToken(tx, key, {
    workspaceId: app.workspaceId,
    slackAppId,
  });
  return { ...app, appId: app.appId, slackAppId, botToken, attempt };
}

/**
 * An admin's try at a cleanup that waits for one; null when none does. Its
 * outcome goes to `receiptId` from now on.
 */
export async function recheckSlackAppCleanup(
  tx: Database,
  key: SecretKey,
  slackAppId: string,
  receiptId: string,
): Promise<SurfaceAppCleanupTry | null> {
  const [waiting] = await tx
    .select({ attempts: slackAppCleanups.attempts })
    .from(slackAppCleanups)
    .where(
      and(
        eq(slackAppCleanups.slackAppId, slackAppId),
        isNull(slackAppCleanups.nextAt),
      ),
    )
    .for("update");
  return waiting
    ? beginTry(tx, key, { ...waiting, slackAppId, receiptId })
    : null;
}

export function slackAppCleanupStore(
  db: Database,
  key: SecretKey,
): SurfaceAppCleanupStore {
  return {
    claimCleanup() {
      return db.transaction(async (tx) => {
        const [due] = await tx
          .select({
            slackAppId: slackAppCleanups.slackAppId,
            attempts: slackAppCleanups.attempts,
          })
          .from(slackAppCleanups)
          .where(lte(slackAppCleanups.nextAt, DB_NOW))
          .orderBy(asc(slackAppCleanups.nextAt))
          .limit(1)
          .for("update", { skipLocked: true });
        return due ? beginTry(tx, key, due) : null;
      });
    },

    settleCleanup(tried, { cleanup, tokenGone, next }) {
      return db.transaction(async (tx) => {
        const mine = and(
          eq(slackAppCleanups.slackAppId, tried.slackAppId),
          eq(slackAppCleanups.attempts, tried.attempt),
        );
        const receiptId = { receiptId: slackAppCleanups.receiptId };
        const [kept] =
          next === "done"
            ? await tx.delete(slackAppCleanups).where(mine).returning(receiptId)
            : await tx
                .update(slackAppCleanups)
                .set({ nextAt: next === "admin" ? null : fromDbNow(next.inMs) })
                .where(mine)
                .returning(receiptId);
        if (!kept) return false;
        if (tokenGone || next === "done") {
          await deleteSecretInTx(tx, botTokenSlot(tried));
        }
        if (kept.receiptId !== null) {
          await mergeReceiptResult(tx, kept.receiptId, {
            slack_cleanup: cleanup,
          });
        }
        return true;
      });
    },
  };
}
