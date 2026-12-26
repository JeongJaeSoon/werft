import type { SecretBox, SecretSlot } from "@werft-ai/platform";
import { gt, inArray, lte, not, or, sql } from "drizzle-orm";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { secretValues } from "../schema.ts";
import {
  deleteSecretInTx,
  deleteSecretsOf,
  openSecretStamped,
  renameSecretInTx,
} from "../secrets/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";

// A deleted agent's bot token goes with it, unless a routine's card still
// has to say the routine ended. Then it is kept for that alone, under a
// purpose nothing that posts, listens or reads asks for, and for ten minutes
// at most: the reader looks at the time, whatever became of the purge.

type AppRef = { workspaceId: string; slackAppId: string };

const KEPT_MS = 10 * 60_000;
const PURPOSE = "slack_card_token";

const slotOf = (
  app: AppRef,
  purpose: "slack_bot_token" | typeof PURPOSE,
): SecretSlot => ({
  workspaceId: app.workspaceId,
  owner: { kind: "slack_app", id: app.slackAppId },
  purpose,
});

/** Marks the posted cards the routines were turned on from due; whether any was. */
async function markCardsDue(
  tx: Database,
  { workspaceId, slackAppId }: AppRef,
  routineIds: readonly string[],
): Promise<boolean> {
  const marked = rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE slack_outbox o SET settle_state = 'due'
      FROM routine_proposals p
      WHERE p.turn_id = o.conversation_turn_id
        AND ${inArray(sql`p.routine_id`, [...routineIds])}
        AND o.workspace_id = ${workspaceId}::uuid
        AND o.slack_app_id = ${slackAppId}::uuid
        AND o.kind = 'routine_proposal'
        AND o.status = 'sent' AND o.slack_ts IS NOT NULL
        AND o.settle_state IS DISTINCT FROM 'abandoned'
      RETURNING o.id`),
  );
  return marked.length > 0;
}

/**
 * Destroys the app's bot token in the transaction that deletes its agent, or
 * keeps it for the cards of `routineIds`, which that deletion ended.
 */
export async function endBotToken(
  tx: Database,
  app: AppRef & { hasBotToken: boolean },
  routineIds: readonly string[],
): Promise<void> {
  if (
    app.hasBotToken &&
    routineIds.length > 0 &&
    (await markCardsDue(tx, app, routineIds))
  ) {
    await renameSecretInTx(tx, slotOf(app, "slack_bot_token"), PURPOSE);
    await wakeSlack(tx, "outbox");
    return;
  }
  await deleteSecretInTx(tx, slotOf(app, "slack_bot_token"));
}

export const dropSlackCardToken = (tx: Database, app: AppRef) =>
  deleteSecretInTx(tx, slotOf(app, PURPOSE));

/** The token kept for the app's routine cards; null once its time is over. */
export async function slackCardToken(
  db: Database,
  box: SecretBox,
  app: AppRef,
): Promise<string | null> {
  const kept = await box.withKeysAtHand((keys) =>
    openSecretStamped(
      db,
      keys,
      slotOf(app, PURPOSE),
      gt(secretValues.updatedAt, fromDbNow(-KEPT_MS)),
    ),
  );
  return kept?.value ?? null;
}

/** As the card pass claims them: one drawn with an unknown outcome is owed again. */
const cardOwed = sql`EXISTS (
  SELECT 1 FROM slack_outbox o
  WHERE 'slack_app:' || o.slack_app_id::text = ${secretValues.ownerRef}
    AND o.kind = 'routine_proposal' AND o.status = 'sent'
    AND o.settle_state IS DISTINCT FROM 'abandoned'
    AND (o.settle_state = 'due' OR o.settle_uncertain_latest_at IS NOT NULL))`;

/** Destroys the tokens whose cards are drawn or whose time is over; how many. */
export const purgeSlackCardTokens = (db: Database): Promise<number> =>
  deleteSecretsOf(
    db,
    PURPOSE,
    or(lte(secretValues.updatedAt, fromDbNow(-KEPT_MS)), not(cardOwed)),
  );
