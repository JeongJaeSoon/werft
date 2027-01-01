import { TURN_EMERGENCY_STOPPED_REASON } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";

/** An answer's row once Slack could not say whether it holds it. */
export const SLACK_OUTBOX_UNCONFIRMED = "unconfirmed";

/** The code a send ends uncertain with: a stop's mark on an answer stays. */
const unsureCode = (code: string) =>
  sql`CASE WHEN ${slackOutbox.kind} = 'reply'
    AND ${slackOutbox.errorCode} = ${TURN_EMERGENCY_STOPPED_REASON}
    THEN ${slackOutbox.errorCode} ELSE ${code}::text END`;

/** The code a send that did not go through ends with. */
export const endCode = (ended: { status: string; errorCode: string }) =>
  ended.status === "uncertain" ? unsureCode(ended.errorCode) : ended.errorCode;

/** What a send that outlived its lease ends with. */
export const leaseLost = () =>
  ({
    status: "uncertain",
    errorCode: unsureCode("lease_expired"),
  }) as const;

/**
 * An emergency stop's mark on the answers `covered` that wait for Slack's
 * word: one it does not hold is never sent, the stop over or not
 * (`stopEndsRetry`).
 */
export async function markUnsureAnswers(
  tx: Database,
  covered: SQL,
): Promise<void> {
  await tx.execute(sql`
    UPDATE slack_outbox SET error_code = ${TURN_EMERGENCY_STOPPED_REASON}
    WHERE ${covered} AND status = 'uncertain' AND kind = 'reply'
      AND error_code IS DISTINCT FROM ${SLACK_OUTBOX_UNCONFIRMED}`);
}
