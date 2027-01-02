import {
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** The post [Continue] was pressed on, and who pressed it. */
export type ContinuePressed = {
  sessionId: string;
  channelId: string;
  messageTs: string;
  slackUserId: string;
};

const pauseLine = (at: ContinuePressed): SQL => sql`
  session_id = ${at.sessionId}::uuid AND channel_id = ${at.channelId}
  AND slack_ts = ${at.messageTs} AND kind = 'failure_notice'
  AND body->>'tells' = 'workPausedHeavyTokenUse'`;

/**
 * Has the line say, once its work goes on, who pressed: the first of them.
 * False where it names someone already, or is no such line.
 */
export async function sayWorkContinued(
  db: Database,
  pressed: ContinuePressed,
): Promise<boolean> {
  const over = Object.fromEntries(
    USER_LOCALE_VALUES.map((locale) => [
      locale,
      SLACK_NOTICE_MESSAGES[locale].workPausedContinued.replace(
        "{who}",
        `<@${pressed.slackUserId}>`,
      ),
    ]),
  );
  const named = rowsOf(
    await db.execute(sql`
      UPDATE slack_outbox SET body = body || jsonb_build_object(
        'over', ${JSON.stringify(over)}::jsonb
          -> coalesce(body->>'locale', ${DEFAULT_USER_LOCALE}::text),
        'mention_user_ids', jsonb_build_array(${pressed.slackUserId}::text))
      WHERE ${pauseLine(pressed)} AND body->'over' IS NULL
      RETURNING id`),
  );
  return named.length > 0;
}

/** Takes that back: the work did not go on by their press. */
export async function unsayWorkContinued(
  db: Database,
  pressed: ContinuePressed,
): Promise<void> {
  await db.execute(sql`
    UPDATE slack_outbox SET body = body - 'over' - 'mention_user_ids'
    WHERE ${pauseLine(pressed)}`);
}
