import { SURFACE_CARD_SETTLE_WINDOW_MS } from "@werft-ai/platform";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { questionAskedAgain } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { owesNewestFoot } from "./post-foot.ts";
import { ms } from "./slack-shared.ts";

/**
 * The card of a question asked again goes on the card the thread already has
 * for it, which then stands for the new request alone and is owed a redraw
 * with its buttons. False when there is none to go on: a card of its own is
 * posted then.
 */
export async function goOnCard(
  tx: Database,
  card: Pick<
    typeof slackOutbox.$inferInsert,
    "sessionLinkId" | "dedupeKey" | "body" | "sources" | "sourcesTurn"
  >,
): Promise<boolean> {
  // slackPromptDedupeKey: `prompt:<link id>:<request id>`.
  const own = `prompt:${card.sessionLinkId}:`;
  if (!card.sessionLinkId || !card.dedupeKey.startsWith(own)) return false;
  const before = await questionAskedAgain(tx, card.dedupeKey.slice(own.length));
  if (before === null) return false;
  const o = slackOutbox;
  // A draw under way read the answered request: its edit is taken as
  // uncertain, so the card is drawn again a window later.
  const drawing = sql`${o.settleClaimToken} IS NOT NULL`;
  const [row] = await tx
    .update(o)
    .set({
      dedupeKey: card.dedupeKey,
      body: card.body,
      sources: card.sources,
      sourcesTurn: card.sourcesTurn,
      settleState: "due",
      settleRendered: null,
      settleAttempts: 0,
      settleUncertainRev: sql`${o.settleUncertainRev} + CASE WHEN ${drawing} THEN 1 ELSE 0 END`,
      settleUncertainLatestAt: sql`CASE WHEN ${drawing}
        THEN greatest(${o.settleUncertainLatestAt}, now())
        ELSE ${o.settleUncertainLatestAt} END`,
      settleNextAt: sql`CASE WHEN ${drawing}
        THEN greatest(${o.settleNextAt},
          greatest(${o.settleUncertainLatestAt}, now()) + ${ms(SURFACE_CARD_SETTLE_WINDOW_MS)})
        ELSE ${o.settleNextAt} END`,
    })
    .where(
      and(
        eq(o.dedupeKey, own + before),
        eq(o.status, "sent"),
        isNotNull(o.slackTs),
        sql`${o.settleState} IS DISTINCT FROM 'abandoned'`,
        sql`NOT EXISTS (SELECT 1 FROM slack_outbox d WHERE d.dedupe_key = ${card.dedupeKey})`,
      ),
    )
    .returning({ id: o.id });
  if (row === undefined) return false;
  await owesNewestFoot(tx, card.sessionLinkId);
  await wakeSlack(tx, "outbox");
  return true;
}
