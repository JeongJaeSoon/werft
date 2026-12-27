import {
  type KeysAtHand,
  type SecretBox,
  SecretDecryptError,
  type SecretSlot,
  type SurfaceAppCleanupStore,
  type SurfaceAppCleanupTry,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { slackAppCleanups, slackApps } from "../schema.ts";
import {
  deleteSecretInTx,
  readSecretInTx,
  secretTransaction,
} from "../secrets/index.ts";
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
 * opens here, so it is dropped.
 */
async function takeBotToken(
  tx: Database,
  keys: KeysAtHand,
  app: { workspaceId: string; slackAppId: string },
): Promise<{ botToken: string | null; botTokenUnreadable: boolean }> {
  try {
    const botToken = await readSecretInTx(tx, keys, botTokenSlot(app));
    return { botToken, botTokenUnreadable: false };
  } catch (error) {
    if (!(error instanceof SecretDecryptError)) throw error;
    await deleteSecretInTx(tx, botTokenSlot(app));
    return { botToken: null, botTokenUnreadable: true };
  }
}

/**
 * Stores what is left to do in Slack for an app closed in the caller's
 * transaction, its first try begun and the caller's to make.
 */
export async function bookSlackAppCleanup(
  tx: Database,
  keys: KeysAtHand,
  app: { workspaceId: string; slackAppId: string; receiptId: string | null },
): Promise<SurfaceAppCleanupTry> {
  await tx
    .insert(slackAppCleanups)
    .values({ ...app, attempts: 0, nextAt: DB_NOW });
  return beginTry(tx, keys, {
    slackAppId: app.slackAppId,
    attempts: 0,
    deleteRefused: false,
  });
}

/** The next try of a cleanup row the caller has locked. */
async function beginTry(
  tx: Database,
  keys: KeysAtHand,
  row: {
    slackAppId: string;
    attempts: number;
    deleteRefused: boolean;
    receiptId?: string;
  },
): Promise<SurfaceAppCleanupTry> {
  const { slackAppId, attempts, ...rest } = row;
  const attempt = attempts + 1;
  await tx
    .update(slackAppCleanups)
    .set({ attempts: attempt, nextAt: fromDbNow(TRY_LEASE_MS), ...rest })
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
  return {
    ...app,
    appId: app.appId,
    slackAppId,
    attempt,
    deleteRefused: row.deleteRefused,
    ...(await takeBotToken(tx, keys, {
      workspaceId: app.workspaceId,
      slackAppId,
    })),
  };
}

/**
 * An admin's try at a cleanup that waits for one, the delete included; null
 * when none does. Its outcome goes to `receiptId` from now on.
 */
export async function recheckSlackAppCleanup(
  tx: Database,
  keys: KeysAtHand,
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
    ? beginTry(tx, keys, {
        ...waiting,
        deleteRefused: false,
        slackAppId,
        receiptId,
      })
    : null;
}

export function slackAppCleanupStore(
  db: Database,
  box: SecretBox,
): SurfaceAppCleanupStore {
  return {
    claimCleanup() {
      return secretTransaction(db, box, async (tx, keys) => {
        const [due] = await tx
          .select({
            slackAppId: slackAppCleanups.slackAppId,
            attempts: slackAppCleanups.attempts,
            deleteRefused: slackAppCleanups.deleteRefused,
          })
          .from(slackAppCleanups)
          .where(lte(slackAppCleanups.nextAt, DB_NOW))
          .orderBy(asc(slackAppCleanups.nextAt))
          .limit(1)
          .for("update", { skipLocked: true });
        return due ? beginTry(tx, keys, due) : null;
      });
    },

    settleCleanup(tried, { cleanup, tokenGone, deleteRefused, next }) {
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
                .set({
                  nextAt: next === "admin" ? null : fromDbNow(next.inMs),
                  deleteRefused,
                })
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
