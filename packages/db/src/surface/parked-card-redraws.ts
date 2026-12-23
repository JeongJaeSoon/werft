import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";

/**
 * Owes a redraw to the cards of requests whose expiry a park moved. A card
 * not sent yet keeps the mark until it is: its blocks were written before.
 */
export async function redrawParkedCards(
  tx: Database,
  input: { sessionId: string; requestIds: readonly string[] },
): Promise<void> {
  if (input.requestIds.length === 0) return;
  const o = slackOutbox;
  // A draw under way may have read the old expiry: its edit is taken as
  // uncertain, so finishing it leaves the card owed.
  const drawing = sql`${o.settleClaimToken} IS NOT NULL`;
  const rows = await tx
    .update(o)
    .set({
      settleState: "due",
      // Nothing drawn yet counts as shown, so an open card is sent again.
      settleRendered: null,
      settleUncertainRev: sql`${o.settleUncertainRev} + CASE WHEN ${drawing} THEN 1 ELSE 0 END`,
      settleUncertainLatestAt: sql`CASE WHEN ${drawing}
        THEN greatest(${o.settleUncertainLatestAt}, now())
        ELSE ${o.settleUncertainLatestAt} END`,
    })
    .where(
      and(
        eq(o.sessionId, input.sessionId),
        eq(o.kind, "input_notice"),
        // slackPromptDedupeKey: `prompt:<link id>:<request id>`.
        sql`${o.dedupeKey} LIKE 'prompt:%'`,
        inArray(
          sql`substr(${o.dedupeKey}, 8 + position(':' in substr(${o.dedupeKey}, 8)))`,
          [...input.requestIds],
        ),
        sql`${o.settleState} IS DISTINCT FROM 'abandoned'`,
      ),
    )
    .returning({ id: o.id });
  if (rows.length > 0) await wakeSlack(tx, "outbox");
}
