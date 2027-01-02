import type {
  ModelCallBusyCount,
  ModelCallBusySpell,
  ModelCallFilter,
  ModelCallNames,
  ModelCallNumber,
  ModelCallPeriod,
  ModelCallReader,
  ModelCallRow,
  ModelCallRows,
  ModelCallSort,
  ModelCallStore,
} from "@werft-ai/platform";
import { and, eq, inArray, max, type SQL, sql } from "drizzle-orm";
import {
  agentSpans,
  agentsHiddenFrom,
  conversationVisibleTo,
} from "../access-control/index.ts";
import { servedTitle } from "../conversations/index.ts";
import { decodeModelCallCursor, encodeModelCallCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  attempts,
  conversations,
  modelCallArchives,
  modelCalls,
  providerUsage,
  sessions,
} from "../schema.ts";
import type { ArchivedObjectSource } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  modelCallsNear,
  movedInOrder,
  movedNumbered,
  movedPage,
  pageOf,
  partsOfRows,
  withTurnCalls,
} from "./model-call-moved.ts";
import {
  createPartLines,
  type Moved,
  naming,
  overlaps,
  partsOfNumber,
  recordset,
  shelvesOf,
  withMoved,
  withParts,
} from "./model-call-parts.ts";
import {
  askedIn,
  inPeriod,
  inReach,
  type Place,
  planned,
  seenOnly,
  visibleOf,
} from "./model-call-reach.ts";
import {
  COLUMNS,
  FAILED,
  KNOWN,
  keptBy,
  type ModelCallAfter,
  modelCallHealth,
  modelCallPage,
  modelCallSummary,
  modelCallsNumbered,
  modelCallTook,
  modelCallUsual,
  SORTED,
} from "./model-call-reads.ts";
import { modelCallsOfTools, toolsOfModelCall } from "./model-call-tools.ts";
import { talkCost, talkFrom } from "./talk-cost.ts";

/** What a page goes on from, of a cursor this same sort gave. */
function afterOf(cursor: string | undefined, sort: ModelCallSort) {
  if (cursor === undefined) return undefined;
  const { at, id } = decodeModelCallCursor(cursor, sort);
  return { exchangeId: id, [SORTED[sort].of]: at } as ModelCallAfter;
}

type BusyRow = {
  nth: number;
  calls: string | number;
  failed: string | number;
  other_calls: string | number;
  other_failed: string | number;
  at: string | null;
  since: string | number;
};

/** What the filters keep of each spell, in the order of `spells`. */
export async function modelCallBusy(
  db: Database,
  reader: ModelCallReader,
  spells: readonly ModelCallBusySpell[],
  filter: ModelCallFilter,
  until: Date,
): Promise<ModelCallBusyCount[]> {
  const starts = spells.map(({ since }) => since.getTime());
  if (starts.length === 0) return [];
  const connections = [...new Set(spells.flatMap((of) => of.connectionIds))];
  const ofSpells = sql`${await inReach(db, reader)}
    AND ${inPeriod({ since: new Date(Math.min(...starts)), until })}
    AND c.connection_id = ANY(${sql.param(connections)}::text[])`;
  // No index finds a text, so who sees each place is asked without it: looked
  // for once in the calls, not twice.
  const { text, channelsNamed = [], ...others } = filter;
  const seen = await seenOnly(
    db,
    reader,
    sql`${ofSpells} AND ${keptBy(db, reader, others)}`,
  );
  const read =
    text === undefined
      ? seen
      : sql`${seen} AND ${keptBy(db, reader, { text, channelsNamed })}`;
  const listed = sql.join(
    spells.map(
      (of, nth) =>
        sql`(${nth}::integer, ${of.model}::text, ${sql.param([...of.connectionIds])}::text[],
          ${of.since.toISOString()}::timestamptz, ${of.until.toISOString()}::timestamptz)`,
    ),
    sql`, `,
  );
  const sumOf = (column: SQL, some: SQL) =>
    sql`COALESCE(sum(${column}) FILTER (WHERE ${some}), 0)`;
  const meanwhile = sql`h.hour < s.until`;
  const own = sql`${meanwhile} AND h.model = s.model`;
  const other = sql`${meanwhile} AND h.model <> s.model`;
  const rows = await planned<BusyRow>(
    db,
    // The hours after the last failure's own are added up whole; the calls of
    // the hour it was in are read again, for those after it.
    sql`WITH hours AS MATERIALIZED (
      SELECT c.connection_id, c.model, date_trunc('hour', c.ended_at, 'UTC') AS hour,
        count(*) FILTER (WHERE ${KNOWN}) AS calls,
        count(*) FILTER (WHERE ${FAILED}) AS failed,
        count(*) FILTER (WHERE c.ended_as = 'succeeded') AS succeeded,
        max(c.ended_at) FILTER (WHERE ${FAILED}) AS at
      FROM ${modelCalls} c WHERE ${read} GROUP BY 1, 2, 3
    ), told AS (
      SELECT s.nth, s.model, s.connections, ${sumOf(sql`h.calls`, own)} AS calls,
        ${sumOf(sql`h.failed`, own)} AS failed,
        ${sumOf(sql`h.calls`, other)} AS other_calls,
        ${sumOf(sql`h.failed`, other)} AS other_failed,
        max(h.at) FILTER (WHERE h.model = s.model) AS at
      FROM (VALUES ${listed}) s(nth, model, connections, since, until)
      LEFT JOIN hours h ON h.connection_id = ANY(s.connections)
        AND h.hour >= date_trunc('hour', s.since, 'UTC')
      GROUP BY 1, 2, 3
    )
    SELECT t.nth, t.calls, t.failed, t.other_calls, t.other_failed, t.at::text AS at,
      (SELECT COALESCE(sum(h.succeeded), 0) FROM hours h
        WHERE h.connection_id = ANY(t.connections) AND h.model = t.model AND h.hour > t.at)
      + (SELECT count(*) FROM ${modelCalls} c
        WHERE ${read} AND c.connection_id = ANY(t.connections) AND c.model = t.model
          AND c.ended_as = 'succeeded' AND c.ended_at > t.at
          AND c.ended_at < date_trunc('hour', t.at, 'UTC') + interval '1 hour') AS since
    FROM told t ORDER BY t.nth`,
  );
  return rows.map((row) => ({
    calls: Number(row.calls),
    failed: Number(row.failed),
    otherCalls: Number(row.other_calls),
    otherFailed: Number(row.other_failed),
    lastFailedAt: row.at === null ? null : new Date(row.at),
    succeededSince: Number(row.since),
  }));
}

/**
 * The next calls of a file of the period, oldest first: of the next `limit`
 * the filters keep, those the viewer may see. So each chunk is as short a
 * read as the last, however many are hidden.
 */
export async function modelCallChunk(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter,
  { after, limit }: { after?: ModelCallAfter | undefined; limit: number },
  moved?: Moved,
): Promise<ModelCallRows> {
  if (moved) {
    const where = sql`${await inReach(db, reader)} AND ${inPeriod(period)}
      AND ${keptBy(db, reader, filter)}`;
    return movedInOrder(moved, where, { after, limit, oldestFirst: true });
  }
  const from = sql`(${after?.endedAt ?? null}::timestamptz, ${after?.exchangeId ?? null}::text)`;
  const next = await planned<Place & { id: string; at: string }>(
    db,
    sql`SELECT c.exchange_id AS id, c.ended_at::text AS at,
        c.session_id AS session, c.conversation_id AS conversation
      FROM ${modelCalls} c
      WHERE ${await inReach(db, reader)} AND ${inPeriod(period)} AND ${keptBy(db, reader, filter)}
        AND ${
          after === undefined
            ? sql`true`
            : sql`c.ended_at >= ${after.endedAt}::timestamptz AND (c.ended_at, c.exchange_id) > ${from}`
        }
      ORDER BY c.ended_at, c.exchange_id LIMIT ${limit}`,
    false,
  );
  const last = next.at(-1);
  const rows = await planned<ModelCallRow>(
    db,
    sql`SELECT ${COLUMNS} FROM ${modelCalls} c
      WHERE c.exchange_id = ANY(${sql.param(next.map(({ id }) => id))}::text[])
        AND ${askedIn(await visibleOf(db, reader, next, false))}
      ORDER BY c.ended_at, c.exchange_id`,
    false,
  );
  return {
    rows,
    next:
      last === undefined || next.length < limit
        ? null
        : encodeModelCallCursor({ sort: "recent", at: last.at, id: last.id }),
  };
}

/** What each call's own row does not hold, by its number. */
export async function modelCallNames(
  db: Database,
  { viewer }: Pick<ModelCallReader, "viewer">,
  rows: readonly ModelCallRow[],
): Promise<Map<string, ModelCallNames>> {
  if (rows.length === 0) return new Map();
  // Of the rows in hand: a moved call has none in the table.
  const calls = recordset(
    rows.map((row) => ({
      exchange_id: row.exchangeId,
      agent_id: row.agentId,
      session_id: row.sessionId,
      conversation_id: row.conversationId,
      attempt_id: row.attemptId,
    })),
    `exchange_id text, agent_id uuid, session_id uuid, conversation_id uuid,
     attempt_id text`,
  );
  const names = rowsOf<ModelCallNames & { id: string }>(
    await db.execute(sql`SELECT c.exchange_id AS id, a.name AS "agentName",
        ${servedTitle("s", { db, viewer })} AS "sessionTitle",
        CASE WHEN v.kind = 'channel' THEN json_build_object(
          'agentId', v.agent_id, 'channelId', v.channel_id) END AS channel,
        v.kind AS "conversationKind", t.execution_id AS "executionId",
        conversation_calls.conversation_turn_id AS "conversationTurnId",
        (CASE WHEN COALESCE(u.priced_by, conversation_calls.priced_by) = 'unknown' THEN NULL
          ELSE COALESCE(u.cost_usd, ${talkCost}) END)::text AS "costUsd",
        COALESCE(u.estimated, (conversation_calls.usage->>'estimated')::boolean, false)
          AS "costEstimated"
      FROM (${calls}) c
      LEFT JOIN ${agents} a ON a.id = c.agent_id
      LEFT JOIN ${sessions} s ON s.id = c.session_id
      LEFT JOIN ${conversations} v ON v.id = c.conversation_id
      LEFT JOIN ${attempts} t ON t.id = c.attempt_id
      LEFT JOIN ${providerUsage} u ON u.exchange_id = c.exchange_id
      LEFT JOIN (${talkFrom}) ON conversation_calls.exchange_id = c.exchange_id`),
  );
  return new Map(names.map(({ id, ...of }) => [id, of]));
}

/** The session or conversation a filter keeps, as a moved call's line has it. */
const placeOf = ({ sessionId, conversationId }: ModelCallFilter) => {
  const place = sessionId ?? conversationId;
  return place === undefined ? {} : { named: place.toLowerCase() };
};

/** What every line of a number's calls has in it, when that is plain. */
function textOf(number: ModelCallNumber): string | undefined {
  // Those two are told by other tables than the call's own row.
  if ("conversationTurnId" in number || "executionId" in number) return;
  const [text = ""] = Object.values(number);
  const plain = /^[\w-]+$/.test(text) ? text : undefined;
  return "sessionId" in number || "agentId" in number
    ? plain?.toLowerCase()
    : plain;
}

export function createPostgresModelCallStore(
  db: Database,
  {
    archive,
    onUnlike,
  }: {
    /** Where moved calls are read; without it a day with any is refused. */
    archive?: ArchivedObjectSource | undefined;
    /** Days added up were not to be trusted, and the calls were read instead. */
    onUnlike?: () => void;
  } = {},
): ModelCallStore {
  const lines = createPartLines(archive);
  const numberedInTurn = async (
    reader: ModelCallReader,
    { rows, next }: ModelCallRows,
  ): Promise<ModelCallRows> => ({
    rows: await withParts(
      db,
      (at) => partsOfRows(at, reader, rows),
      (tx, parts) => withTurnCalls(tx, reader, lines, rows, parts),
    ),
    next,
  });
  return {
    async recordedSince(workspaceId) {
      const [row] = rowsOf<{ at: string | null }>(
        await db.execute(sql`SELECT date_trunc('hour', least(
            (SELECT c.ended_at FROM ${modelCalls} c
              WHERE c.workspace_id = ${workspaceId}::uuid
              ORDER BY c.ended_at LIMIT 1),
            (SELECT min(a.first_ended_at) FROM ${modelCallArchives} a
              WHERE a.workspace_id = ${workspaceId}::uuid)
          ), 'UTC')::text AS at`),
      );
      return row?.at ? new Date(row.at) : null;
    },

    agentsHiddenFrom: (workspaceId, viewer) =>
      agentsHiddenFrom(db, workspaceId, viewer),

    channelsCalling: async ({ workspaceId, viewer }, period) =>
      rowsOf<{ id: string; agentId: string; channelId: string }>(
        await db.execute(sql`SELECT v.id, v.agent_id AS "agentId",
            v.channel_id AS "channelId"
          FROM ${conversations} v
          WHERE v.workspace_id = ${workspaceId}::uuid AND v.kind = 'channel'
            AND (EXISTS (SELECT 1 FROM ${modelCalls} c
                WHERE c.conversation_id = v.id AND ${inPeriod(period)})
              OR EXISTS (SELECT 1 FROM ${modelCallArchives} a
                WHERE a.workspace_id = v.workspace_id
                  AND ${overlaps(period)} AND ${naming(sql`v.id`)}))
            AND ${conversationVisibleTo(viewer, sql`v.id`)}
          ORDER BY v.id`),
      ),

    agentSpans: (workspaceId, userId) => agentSpans(db, workspaceId, userId),

    async agentNames(workspaceId, ids) {
      const rows = await db
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            inArray(agents.id, [...ids]),
          ),
        );
      return new Map(rows.map(({ id, name }) => [id, name]));
    },

    async movedThrough(workspaceId) {
      const [row] = await db
        .select({ day: max(modelCallArchives.day) })
        .from(modelCallArchives)
        .where(eq(modelCallArchives.workspaceId, workspaceId));
      return row?.day ?? null;
    },

    summary: (reader, period, filter, buckets) =>
      withMoved(
        db,
        reader,
        lines,
        period,
        (tx, moved) =>
          modelCallSummary(
            tx,
            reader,
            period,
            filter,
            buckets,
            onUnlike,
            moved,
          ),
        placeOf(filter),
      ),
    took: (reader, period, filter) =>
      withMoved(
        db,
        reader,
        lines,
        period,
        (tx, moved) => modelCallTook(tx, reader, period, filter, moved),
        placeOf(filter),
      ),
    health(reader, period, picked) {
      const read = (tx: Database, moved?: Moved) =>
        modelCallHealth(tx, reader, period, picked, onUnlike, moved);
      return withMoved(db, reader, lines, period, read, { asked: picked });
    },
    busy: (reader, spells, filter, until) =>
      modelCallBusy(db, reader, spells, filter, until),

    async page(reader, period, filter, { sort, after, limit }) {
      const from = afterOf(after, sort);
      const page = { sort, limit, ...(from && { after: from }) };
      const read = async (tx: Database, moved?: Moved) =>
        moved
          ? movedPage(tx, reader, moved, period, filter, page)
          : pageOf(
              await modelCallPage(tx, reader, period, filter, {
                ...page,
                limit: limit + 1,
              }),
              sort,
              limit,
            );
      return numberedInTurn(
        reader,
        await withMoved(db, reader, lines, period, read, {
          ...placeOf(filter),
          anyLength: sort === "recent",
        }),
      );
    },

    async chunk(reader, period, filter, { after, limit }) {
      const page = { after: afterOf(after, "recent"), limit };
      return numberedInTurn(
        reader,
        await withMoved(
          db,
          reader,
          lines,
          period,
          (tx, moved) =>
            modelCallChunk(tx, reader, period, filter, page, moved),
          { ...placeOf(filter), anyLength: true },
        ),
      );
    },

    async numbered(reader, number, { after, limit, period }) {
      const from = afterOf(after, "recent");
      const page = { limit, period, ...(from && { after: from }) };
      const told = await withParts(
        db,
        (at) => partsOfNumber(at, reader, number, period),
        async (tx, parts) => {
          if (parts.length > 0) {
            const moved = await shelvesOf(
              tx,
              reader,
              lines,
              parts,
              textOf(number),
            );
            return movedNumbered(tx, reader, moved, number, page);
          }
          const rows = await modelCallsNumbered(
            tx,
            reader,
            number,
            limit + 1,
            from,
            period,
          );
          return pageOf(rows, "recent", limit);
        },
      );
      return numberedInTurn(reader, told);
    },

    usual: (reader, of, until) => modelCallUsual(db, reader, of, until),
    near: (reader, row, limit) => modelCallsNear(db, reader, lines, row, limit),
    tools: (reader, row) => toolsOfModelCall(db, reader, lines, row),
    ofTools: (reader, ids) => modelCallsOfTools(db, reader, lines, ids),
    names: (reader, rows) => modelCallNames(db, reader, rows),
  };
}
