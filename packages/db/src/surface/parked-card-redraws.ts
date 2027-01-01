import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { stillShared } from "./detached-threads.ts";
import { outdatesDraw } from "./slack-shared.ts";

/**
 * Owes a redraw to the cards of requests whose expiry a park moved. A card
 * not sent yet keeps the mark through its send (the outbox's `settle`): its
 * blocks were written before.
 */
export async function redrawParkedCards(
  tx: Database,
  input: { sessionId: string; requestIds: readonly string[] },
): Promise<void> {
  if (input.requestIds.length === 0) return;
  const o = slackOutbox;
  const rows = await tx
    .update(o)
    .set({
      settleState: "due",
      // Nothing drawn yet counts as shown, so an open card is sent again.
      settleRendered: null,
      ...outdatesDraw(),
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
        // A detached thread's card stays as it is until its request ends.
        stillShared(tx, sql.raw('"slack_outbox"')),
      ),
    )
    .returning({ id: o.id });
  if (rows.length > 0) await wakeSlack(tx, "outbox");
}
