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
import {
  besideLost,
  isLost,
  mayBeMoved,
  type PartLines,
  partsNear,
  recordset,
  shelvesOf,
  withParts,
} from "./model-call-parts.ts";
import { inReach } from "./model-call-reach.ts";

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
  reader: ModelCallReader,
  lines: PartLines,
  row: Pick<
    ModelCallRow,
    "exchangeId" | "sessionId" | "attemptId" | "providerMessageId" | "endedAt"
  >,
): Promise<ModelCallTool[]> {
  const { exchangeId, sessionId, attemptId, providerMessageId } = row;
  if (!sessionId || !attemptId || !providerMessageId) return [];
  const read = rowsOf<{
    name: string;
    at: Date | string;
    ms: string | number | null;
    outcome: ModelCallTool["outcome"];
  }>(
    await db.execute(sql`
    SELECT t.name, t.at, t.ms, t.outcome
    FROM ${toolCalls} t JOIN ${events} e ON e.id = t.use_event_id
    WHERE t.session_id = ${sessionId}::uuid AND t.attempt_key = ${attemptId}
      AND ${MESSAGE} = ${providerMessageId}
      AND NOT EXISTS (SELECT 1 FROM ${modelCalls} o
        WHERE ${joined(sql`o`, sql`e`)} AND o.provider_message_id = ${providerMessageId}
          AND o.exchange_id <> ${exchangeId})
    ORDER BY t.use_event_id, t.ord`),
  );
  if (read.length > 0 && mayBeMoved(new Date(row.endedAt))) {
    const at = recordset(
      [{ session: sessionId, at: row.endedAt }],
      "session uuid, at timestamptz",
    );
    const parts = await partsNear(db, reader, at);
    // Another call of the number may have been in a lost one: not guessed.
    if (parts.some(isLost)) return [];
    for (const part of parts) {
      const calls = (await lines(part))
        .filter((line) => line.includes(sessionId))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const isOther = calls.some(
        (call) =>
          call.session_id === sessionId &&
          call.attempt_id === attemptId &&
          call.provider_message_id === providerMessageId &&
          call.exchange_id !== exchangeId,
      );
      if (isOther) return [];
    }
  }
  return read.map(({ name, at, ms, outcome }) => ({
    name,
    occurredAt: new Date(at),
    durationMs: ms === null ? null : Number(ms),
    outcome,
  }));
}

/**
 * The model call behind each `tool_use` event, by the event's id; none for
 * one the reader may not see, who may well see the session, and none for an
 * event about whose time the storage lost calls of its session.
 */
export async function modelCallsOfTools(
  db: Database,
  reader: ModelCallReader,
  lines: PartLines,
  useEventIds: readonly number[],
): Promise<Map<number, string>> {
  if (useEventIds.length === 0) return new Map();
  // The numbers first, each event's payload read once: an attempt may hold
  // thousands of calls, and a payload may be large.
  const uses = rowsOf<object>(
    await db.execute(sql`
        SELECT e.id::text AS id, e.session_id AS session, e.attempt_id AS attempt,
          ${MESSAGE} AS message, e.created_at::text AS at
        FROM ${events} e
        WHERE e.id = ANY(${sql.param([...useEventIds])}::bigint[])`),
  );
  const given = recordset(
    uses,
    "id bigint, session uuid, attempt text, message text, at timestamptz",
  );
  return withParts(
    db,
    (at) => partsNear(at, reader, given),
    async (tx, parts) => {
      const { shelves } = await shelvesOf(
        tx,
        reader,
        lines,
        parts.filter((part) => !isLost(part)),
      );
      const unsure = parts.some(isLost)
        ? await besideLost(tx, reader, given, "hour")
        : new Set<string>();
      const reach = await inReach(tx, reader);
      const found = new Map<number, { call: string; seen: boolean }[]>();
      for (const shelf of shelves) {
        const told = await shelf.read<{
          event: string | number;
          call: string;
          seen: boolean;
        }>(
          sql`${reach} AND EXISTS (SELECT 1 FROM (${given}) u
          WHERE u.session = c.session_id AND u.attempt = c.attempt_id
            AND u.message = c.provider_message_id)`,
          // Two calls of one number name neither, whoever may see them.
          ({ from, where }) => sql`SELECT u.id AS event, c.exchange_id AS call,
            (${where}) AS seen
          FROM (${given}) u JOIN ${from} ON c.session_id = u.session
            AND c.attempt_id = u.attempt AND c.provider_message_id = u.message`,
        );
        for (const { event, ...call } of told) {
          const id = Number(event);
          found.set(id, [...(found.get(id) ?? []), call]);
        }
      }
      return new Map(
        [...found].flatMap(([event, [first, ...others]]) =>
          first?.seen === true && others.length === 0 && !unsure.has(`${event}`)
            ? [[event, first.call] as const]
            : [],
        ),
      );
    },
  );
}
