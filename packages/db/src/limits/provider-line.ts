import {
  PROVIDER_LINE_ASKING_MS,
  PROVIDER_LINE_CALM_MS,
  PROVIDER_LINE_LATER_BY_SENT_MS,
  PROVIDER_LINE_OUTS_KEPT_MS,
  PROVIDER_LINE_PLACE_KEPT_MS,
  type ProviderCallGrade,
  type ProviderLineAnswer,
  providerLineAnswer,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  providerCallLine,
  providerLineOuts,
  providerThrottles,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

export type ProviderLineCall = {
  connectionId: string;
  /** The model the provider's 429s are kept under. */
  model: string;
  /**
   * Names the caller's turn and nothing else here: a turn's calls, and its
   * tries of one, stand in the line as one row.
   */
  key: string;
  grade: ProviderCallGrade;
  /** Whose the turn is, as the execution slots key it; null for none read. */
  ownerKey?: string | null | undefined;
  /** The proxy's exchange that asks. */
  exchangeId: string;
  /** providerLineAnswer's `uncachedBytes`. */
  uncachedBytes?: number | undefined;
};

const ms = (value: number) => sql`${value}::int * interval '1 millisecond'`;

/** Whether the row `l` waits and its caller still asks about it, in SQL. */
export const providerLineAsking = (l: SQL) => sql`(${l}.passed_at IS NULL
  AND ${l}.last_asked_at > clock_timestamp() - ${ms(PROVIDER_LINE_ASKING_MS)})`;

/**
 * The lock a connection and model's line changes under, held to the end of
 * `tx`: an ask and a 429 never both read the line as the other left it.
 */
export async function lockProviderLine(
  tx: Database,
  line: { connectionId: string; model: string },
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('provider_call_line'), hashtext(${`${line.connectionId}\u001f${line.model}`}))`,
  );
}

/**
 * The line's answer to one ask (providerLineAnswer), by the database's
 * clock. No line stands once the provider's last wait ran out a while ago,
 * though rows still ask: every call goes and nothing is written. The rows
 * stay, so a 429 within their kept time puts them back where they stood.
 * While the line stands the call takes its row, or finds the one its turn
 * stood in before with the time it first waited from, and goes only in its
 * turn, a send interval after the call the line let out before it. A
 * second-grade call's turn comes later the more of its owner's the line let
 * out in the last minute.
 */
export async function askProviderLine(
  db: Database,
  call: ProviderLineCall,
): Promise<ProviderLineAnswer> {
  const here = (row: SQL) =>
    sql`${row}.connection_id = ${call.connectionId} AND ${row}.model = ${call.model}`;
  const [line] = rowsOf<{ stands: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM ${providerThrottles} pt
          WHERE ${here(sql`pt`)}
            AND pt.throttled_until + ${ms(PROVIDER_LINE_CALM_MS)} > clock_timestamp()) AS stands`),
  );
  if (line?.stands !== true) return { go: true };
  return await db.transaction(async (tx) => {
    await lockProviderLine(tx, call);
    await tx.execute(sql`
      DELETE FROM ${providerCallLine} l
      WHERE ${here(sql`l`)}
        AND l.last_asked_at < clock_timestamp() - ${ms(PROVIDER_LINE_PLACE_KEPT_MS)}`);
    await tx.execute(sql`
      DELETE FROM ${providerLineOuts} l
      WHERE ${here(sql`l`)}
        AND l.out_at < clock_timestamp() - ${ms(PROVIDER_LINE_OUTS_KEPT_MS)}`);
    // A row its turn left keeps waiting_since. The exchange already let out
    // stays out when it asks again; any other ask of the turn waits anew.
    const sameExchange = sql`l.passed_exchange_id = ${call.exchangeId}::uuid`;
    const [mine] = rowsOf<{ out: boolean }>(
      await tx.execute(sql`
        INSERT INTO ${providerCallLine} AS l
          (connection_id, model, line_key, grade, owner_key, waiting_since,
            last_asked_at)
        VALUES (${call.connectionId}, ${call.model}, ${call.key}, ${call.grade},
          ${call.ownerKey ?? null}, clock_timestamp(), clock_timestamp())
        ON CONFLICT (connection_id, model, line_key) DO UPDATE SET
          grade = excluded.grade,
          owner_key = excluded.owner_key,
          last_asked_at = GREATEST(l.last_asked_at, excluded.last_asked_at),
          passed_at = CASE WHEN ${sameExchange} THEN l.passed_at END,
          passed_exchange_id = CASE WHEN ${sameExchange} THEN l.passed_exchange_id END
        RETURNING (passed_at IS NOT NULL) AS out`),
    );
    if (mine?.out === true) return { go: true };
    // A second-grade row stands later by its owner's sends kept above, the
    // ones past the minute gone; a row of no owner key, as an older image
    // writes, by none. A first-grade row stands where it first waited.
    const standsFrom = sql`CASE WHEN l.grade = 'second'
      THEN l.waiting_since + ${ms(PROVIDER_LINE_LATER_BY_SENT_MS)} * COALESCE(s.sent, 0)
      ELSE l.waiting_since END`;
    const [state] = rowsOf<{
      wait_left_ms: number | string | null;
      head_out_ms: number | string | null;
      since_last_out_ms: number | string | null;
      minute_input_tokens: number | string | null;
      ahead: number;
    }>(
      await tx.execute(sql`
        WITH sent AS (
          SELECT x.owner_key, count(*)::int AS sent FROM ${providerLineOuts} x
          WHERE ${here(sql`x`)} GROUP BY x.owner_key
        ), stood AS (
          SELECT l.line_key, l.grade, l.passed_at, l.last_asked_at,
            ${standsFrom} AS stands_from
          FROM ${providerCallLine} l LEFT JOIN sent s ON s.owner_key = l.owner_key
          WHERE ${here(sql`l`)}
        )
        SELECT
          (SELECT pt.minute_input_tokens
            FROM ${providerThrottles} pt WHERE ${here(sql`pt`)}) AS minute_input_tokens,
          (SELECT extract(epoch FROM pt.throttled_until - clock_timestamp()) * 1000
            FROM ${providerThrottles} pt WHERE ${here(sql`pt`)}) AS wait_left_ms,
          (SELECT extract(epoch FROM clock_timestamp() - pt.probe_out_at) * 1000
            FROM ${providerThrottles} pt WHERE ${here(sql`pt`)}) AS head_out_ms,
          (SELECT extract(epoch FROM clock_timestamp() - pt.last_out_at) * 1000
            FROM ${providerThrottles} pt WHERE ${here(sql`pt`)}) AS since_last_out_ms,
          (SELECT count(*)::int FROM stood o, stood me
            WHERE me.line_key = ${call.key} AND o.line_key <> me.line_key
              AND ${providerLineAsking(sql`o`)}
              AND ((o.grade = 'first' AND me.grade = 'second')
                OR (o.grade = me.grade
                  AND (o.stands_from, o.line_key) < (me.stands_from, me.line_key)))
          ) AS ahead`),
    );
    const told = (value: number | string | null | undefined) =>
      value == null ? null : Number(value);
    const answer = providerLineAnswer({
      grade: call.grade,
      waitLeftMs: Number(state?.wait_left_ms ?? 0),
      ahead: state?.ahead ?? 0,
      headOutMs: told(state?.head_out_ms),
      uncachedBytes: call.uncachedBytes,
      minuteInputTokens: told(state?.minute_input_tokens),
      sinceLastOutMs: told(state?.since_last_out_ms),
    });
    if ("tooLarge" in answer) {
      // It leaves the line, so no row waits behind a call that never goes.
      await tx.execute(sql`
        DELETE FROM ${providerCallLine} l
        WHERE ${here(sql`l`)} AND l.line_key = ${call.key}`);
    }
    if (!answer.go) return answer;
    await tx.execute(sql`
      UPDATE ${providerCallLine} l
      SET passed_at = clock_timestamp(), passed_exchange_id = ${call.exchangeId}::uuid
      WHERE ${here(sql`l`)} AND l.line_key = ${call.key}`);
    if (call.grade === "second") {
      await tx.execute(sql`
        INSERT INTO ${providerLineOuts} (connection_id, model, owner_key, out_at)
        VALUES (${call.connectionId}, ${call.model}, ${call.ownerKey ?? null},
          clock_timestamp())`);
    }
    // The line's one clock for its send interval: every authorizer reads
    // and writes it here, under the line's lock.
    await tx.execute(sql`
      UPDATE ${providerThrottles} pt
      SET last_out_at = clock_timestamp(),
        probe_out_at = COALESCE(pt.probe_out_at, clock_timestamp())
      WHERE ${here(sql`pt`)}`);
    return answer;
  });
}

/**
 * The call the exchange made got its answer from the provider: its row
 * leaves the line, so its turn's next call waits from its own first ask.
 */
export async function providerCallAnswered(
  db: Database,
  exchangeId: string,
): Promise<void> {
  await db
    .delete(providerCallLine)
    .where(eq(providerCallLine.passedExchangeId, exchangeId));
}

/**
 * The provider answered the exchange's call 429: its row waits again where
 * it stood, and counts as asking until the wait `until` is over and its
 * caller has had time to send the call again. Under lockProviderLine.
 */
export async function providerCallHeldBack(
  tx: Database,
  exchangeId: string,
  until: SQL,
): Promise<void> {
  await tx
    .update(providerCallLine)
    .set({
      passedAt: null,
      passedExchangeId: null,
      lastAskedAt: sql`GREATEST(${providerCallLine.lastAskedAt}, ${until})`,
    })
    .where(eq(providerCallLine.passedExchangeId, exchangeId));
}
