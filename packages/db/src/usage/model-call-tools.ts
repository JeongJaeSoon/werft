import type {
  ModelCallReader,
  ModelCallRow,
  ModelCallTool,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { events, modelCalls, toolCalls } from "../schema.ts";
import { eventWithNeutralFields } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { inReach, planned, seenOnly } from "./model-call-reach.ts";

/** The number the provider gave the message an event `e` is a part of. */
const MESSAGE = sql`${eventWithNeutralFields(sql`e`)} ->> 'provider_message_id'`;

/**
 * A call and an event of one attempt that hold the same message number. An
 * event that is archived, or came with no number, joins to nothing, and so
 * does a number a provider gave to two calls of an attempt: which of them it
 * was is not guessed from the times.
 */
const joined = (call: SQL, event: SQL) =>
  sql`${call}.session_id = ${event}.session_id
    AND ${call}.attempt_id = ${event}.attempt_id`;

/** The tools `row` asked for, in order. `row` is one the reader is told of. */
export async function toolsOfModelCall(
  db: Database,
  row: Pick<
    ModelCallRow,
    "exchangeId" | "sessionId" | "attemptId" | "providerMessageId"
  >,
): Promise<ModelCallTool[]> {
  const { exchangeId, sessionId, attemptId, providerMessageId } = row;
  if (!sessionId || !attemptId || !providerMessageId) return [];
  const read = await db.execute(sql`
    SELECT t.name, t.at, t.ms, t.outcome
    FROM ${toolCalls} t JOIN ${events} e ON e.id = t.use_event_id
    WHERE t.session_id = ${sessionId}::uuid AND t.attempt_key = ${attemptId}
      AND ${MESSAGE} = ${providerMessageId}
      AND NOT EXISTS (SELECT 1 FROM ${modelCalls} o
        WHERE ${joined(sql`o`, sql`e`)} AND o.provider_message_id = ${providerMessageId}
          AND o.exchange_id <> ${exchangeId})
    ORDER BY t.use_event_id, t.ord`);
  return rowsOf<{
    name: string;
    at: Date | string;
    ms: string | number | null;
    outcome: ModelCallTool["outcome"];
  }>(read).map(({ name, at, ms, outcome }) => ({
    name,
    occurredAt: new Date(at),
    durationMs: ms === null ? null : Number(ms),
    outcome,
  }));
}

/**
 * The model call behind each `tool_use` event, by the event's id; none for
 * one the reader may not see, who may well see the session.
 */
export async function modelCallsOfTools(
  db: Database,
  reader: ModelCallReader,
  useEventIds: readonly number[],
): Promise<Map<number, string>> {
  if (useEventIds.length === 0) return new Map();
  // The numbers first, each event's payload read once: an attempt may hold
  // thousands of calls, and a payload may be large.
  const asked = rowsOf<{ event: string | number; call: string }>(
    await db.execute(sql`
      WITH uses AS MATERIALIZED (
        SELECT e.id, e.session_id, e.attempt_id, ${MESSAGE} AS message
        FROM ${events} e
        WHERE e.id = ANY(${sql.param([...useEventIds])}::bigint[]))
      SELECT u.id AS event, min(c.exchange_id) AS call
      FROM uses u JOIN ${modelCalls} c
        ON ${joined(sql`c`, sql`u`)} AND c.provider_message_id = u.message
      GROUP BY u.id HAVING count(*) = 1`),
  );
  const ids = sql.param([...new Set(asked.map(({ call }) => call))]);
  const read = await seenOnly(
    db,
    reader,
    sql`${await inReach(db, reader)} AND c.exchange_id = ANY(${ids}::text[])`,
    { shared: false },
  );
  const seen = new Set(
    (
      await planned<{ id: string }>(
        db,
        sql`SELECT c.exchange_id AS id FROM ${modelCalls} c WHERE ${read}`,
        false,
      )
    ).map(({ id }) => id),
  );
  return new Map(
    asked.flatMap(({ event, call }) =>
      seen.has(call) ? [[Number(event), call] as const] : [],
    ),
  );
}
