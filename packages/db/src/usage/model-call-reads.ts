import {
  MODEL_CALL_END_VALUES,
  type ModelCallEnd,
  type ModelCallKind,
  type ModelCallOutcome,
  type ModelCallStreamError,
  modelCallResultOf,
} from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { and, inArray, type SQL, sql } from "drizzle-orm";
import {
  conversationVisibleTo,
  sessionVisibleTo,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { attempts, modelCalls, sessions } from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** Whose calls a read may answer for, whatever else it asks. */
export type ModelCallReader = {
  workspaceId: string;
  /** Decides each session and conversation a call was asked for in. */
  viewer: SessionViewer;
  /** The agents whose usage the viewer reads; null for every agent. */
  agentIds: readonly string[] | null;
};

/** By when a call went, from `since` up to `until`. */
export type ModelCallPeriod = { since: Date; until: Date };

export type ModelCallFilter = {
  outcomes?: readonly ModelCallOutcome[];
  models?: readonly string[];
  agentIds?: readonly string[];
  connectionIds?: readonly string[];
  sessionId?: string;
};

export type ModelCallRow = {
  exchangeId: string;
  kind: ModelCallKind;
  agentId: string | null;
  connectionId: string | null;
  sessionId: string | null;
  conversationId: string | null;
  attemptId: string | null;
  turnSequence: number | null;
  model: string;
  endedAs: ModelCallEnd;
  httpStatus: number | null;
  streamError: ModelCallStreamError | null;
  providerRequestId: string | null;
  providerMessageId: string | null;
  firstHeaderMs: number | null;
  durationMs: number | null;
  /** As the database writes it, to the microsecond a page goes on from. */
  startedAt: string;
};

export type ModelCallSort = "recent" | "longest" | "slowest_first_response";

type EndCount = {
  endedAs: ModelCallEnd;
  /** Told for an `error` alone, whose reason it decides. */
  httpStatus: number | null;
  calls: number;
};
type Latency = { p50Ms: number | null; p95Ms: number | null };

export type ModelCallSummary = {
  /** Every bucket of the period in order, one with no call too. */
  buckets: ({ since: Date; ends: EndCount[] } & Latency)[];
  firstResponse: Latency;
  /** What each choice of a filter would keep, under the other filters. */
  counts: {
    ends: EndCount[];
    models: { key: string; calls: number }[];
    agents: { key: string | null; calls: number }[];
    connections: { key: string | null; calls: number }[];
  };
};

const at = (date: Date) => sql`${date.toISOString()}::timestamptz`;

const endsOf = (outcomes: readonly ModelCallOutcome[]) =>
  MODEL_CALL_END_VALUES.filter((end) =>
    outcomes.includes(modelCallResultOf({ end, httpStatus: null }).outcome),
  );

/** The calls the enclosing query reads as `c`, before who may see each. */
const inReach = ({ workspaceId, agentIds }: ModelCallReader): SQL =>
  sql`c.workspace_id = ${workspaceId}::uuid AND ${
    agentIds === null ? sql`true` : inArray(sql`c.agent_id`, [...agentIds])
  }`;

const inPeriod = ({ since, until }: ModelCallPeriod): SQL =>
  sql`c.started_at >= ${at(since)} AND c.started_at < ${at(until)}`;

const filters = (filter: ModelCallFilter) => {
  const oneOf = (column: SQL, values: readonly string[] | undefined) =>
    values && inArray(column, [...values]);
  return {
    ends: filter.outcomes && oneOf(sql`c.ended_as`, endsOf(filter.outcomes)),
    models: oneOf(sql`c.model`, filter.models),
    agents: oneOf(sql`c.agent_id`, filter.agentIds),
    connections: oneOf(sql`c.connection_id`, filter.connectionIds),
  };
};

const ofSession = ({ sessionId }: ModelCallFilter): SQL =>
  sessionId === undefined ? sql`true` : sql`c.session_id = ${sessionId}::uuid`;

const sessionSeen = (db: Database, viewer: SessionViewer, id: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions.id} = ${id}
    AND ${sessionVisibleTo(db, viewer)} AND NOT ${sessionCleanedUp(sessions.id)})`;

/**
 * The viewer may see the session or the conversation of the call `c`; one
 * that names neither is hidden. A call is left out of every figure and list
 * by this one rule, so no number tells that a hidden one is there.
 */
const callSeen = (db: Database, viewer: SessionViewer): SQL =>
  sql`CASE WHEN c.session_id IS NOT NULL
    THEN ${sessionSeen(db, viewer, sql`c.session_id`)}
    ELSE ${conversationVisibleTo(viewer, sql`c.conversation_id`)} END`;

/** `callSeen`, asked once of each place in `calls` instead of each call. */
const placesSeen = (db: Database, viewer: SessionViewer, calls: SQL): SQL =>
  sql`SELECT place FROM (
      SELECT DISTINCT session_id AS place FROM ${calls}
      WHERE session_id IS NOT NULL) asked
    WHERE ${sessionSeen(db, viewer, sql`asked.place`)}
    UNION ALL
    SELECT place FROM (
      SELECT DISTINCT conversation_id AS place FROM ${calls}
      WHERE session_id IS NULL AND conversation_id IS NOT NULL) talked
    WHERE ${conversationVisibleTo(viewer, sql`talked.place`)}`;

const PLACE = sql`COALESCE(c.session_id, c.conversation_id)`;

// Its subqueries push a plan's cost past jit_above_cost, and compiling then
// takes longer than the read (statusCounts in session-fleet.ts).
const withoutJit = <T>(db: Database, statement: SQL): Promise<T[]> =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    return rowsOf<T>(await tx.execute(statement));
  });

/**
 * What the viewer may see of a period: its calls by how they ended and the
 * wait for the first response in `count` equal buckets, and what each filter
 * would keep. One statement, so every figure is of the same calls.
 */
export async function modelCallSummary(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter,
  count: number,
): Promise<ModelCallSummary> {
  const since = period.since.getTime();
  const width = (period.until.getTime() - since) / count;
  const bucket = sql`width_bucket(extract(epoch FROM c.started_at)::float8,
    ${since / 1_000}::float8, ${period.until.getTime() / 1_000}::float8, ${count}::integer)`;
  const read = sql`${inReach(reader)} AND ${inPeriod(period)} AND ${ofSession(filter)}`;
  const kept = filters(filter);
  const all = and(...Object.values(kept)) ?? sql`true`;
  const besides = (own: keyof typeof kept) =>
    and(...Object.values({ ...kept, [own]: undefined })) ?? sql`true`;
  const choices = (part: "models" | "agents" | "connections", key: SQL) => sql`
    SELECT ${part}, NULL::integer, NULL, NULL::integer, ${key}, sum(c.calls),
      NULL::integer, NULL::integer
    FROM cube c WHERE ${besides(part)} GROUP BY ${key}`;
  const rows = await withoutJit<{
    part: "bucket" | "ends" | "models" | "agents" | "connections" | "wait";
    bucket: number | null;
    ended_as: ModelCallEnd;
    http_status: number | null;
    key: string | null;
    calls: string | number;
    p50: number | null;
    p95: number | null;
  }>(
    db,
    // Cells keep the place apart, so who may see it is asked once a place and
    // the period is counted once; the cube drops it.
    sql`WITH cells AS MATERIALIZED (
      SELECT c.session_id, c.conversation_id, ${bucket} AS bucket, c.ended_as,
        CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
        c.model, c.agent_id, c.connection_id, count(*) AS calls
      FROM ${modelCalls} c WHERE ${read}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    ), seen AS MATERIALIZED (${placesSeen(db, reader.viewer, sql`cells`)}),
    cube AS MATERIALIZED (
      SELECT c.bucket, c.ended_as, c.http_status, c.model, c.agent_id,
        c.connection_id, sum(c.calls) AS calls
      FROM cells c JOIN seen ON seen.place = ${PLACE}
      GROUP BY 1, 2, 3, 4, 5, 6
    )
    SELECT 'bucket' AS part, c.bucket, c.ended_as, c.http_status,
      NULL::text AS key, sum(c.calls) AS calls,
      NULL::integer AS p50, NULL::integer AS p95
    FROM cube c WHERE ${all} GROUP BY c.bucket, c.ended_as, c.http_status
    UNION ALL
    SELECT 'ends', NULL, c.ended_as, c.http_status, NULL, sum(c.calls), NULL, NULL
    FROM cube c WHERE ${besides("ends")} GROUP BY c.ended_as, c.http_status
    UNION ALL ${choices("models", sql`c.model`)}
    UNION ALL ${choices("agents", sql`c.agent_id::text`)}
    UNION ALL ${choices("connections", sql`c.connection_id`)}
    UNION ALL
    SELECT 'wait', waited.bucket, NULL, NULL, NULL, count(*),
      percentile_disc(0.5) WITHIN GROUP (ORDER BY waited.ms),
      percentile_disc(0.95) WITHIN GROUP (ORDER BY waited.ms)
    FROM (SELECT ${bucket} AS bucket, c.first_header_ms AS ms
      FROM ${modelCalls} c JOIN seen ON seen.place = ${PLACE}
      WHERE ${read} AND ${all} AND c.first_header_ms IS NOT NULL) waited
    GROUP BY GROUPING SETS ((waited.bucket), ())`,
  );
  const of = (part: (typeof rows)[number]["part"]) =>
    rows.filter((row) => row.part === part);
  const endCount = (row: (typeof rows)[number]): EndCount => ({
    endedAs: row.ended_as,
    httpStatus: row.http_status,
    calls: Number(row.calls),
  });
  const choicesOf = (part: "agents" | "connections") =>
    of(part).map(({ key, calls }) => ({ key, calls: Number(calls) }));
  const ended = Map.groupBy(of("bucket"), (row) => row.bucket);
  const waits = new Map(of("wait").map((row) => [row.bucket, row]));
  const latency = (nth: number | null): Latency => ({
    p50Ms: waits.get(nth)?.p50 ?? null,
    p95Ms: waits.get(nth)?.p95 ?? null,
  });
  return {
    buckets: Array.from({ length: count }, (_, index) => ({
      since: new Date(since + index * width),
      ends: (ended.get(index + 1) ?? []).map(endCount),
      ...latency(index + 1),
    })),
    firstResponse: latency(null),
    counts: {
      ends: of("ends").map(endCount),
      models: of("models").map(({ key, calls }) => ({
        key: key ?? "",
        calls: Number(calls),
      })),
      agents: choicesOf("agents"),
      connections: choicesOf("connections"),
    },
  };
}

const COLUMNS = sql`c.exchange_id AS "exchangeId", c.kind,
  c.agent_id AS "agentId", c.connection_id AS "connectionId",
  c.session_id AS "sessionId", c.conversation_id AS "conversationId",
  c.attempt_id AS "attemptId", c.turn_sequence AS "turnSequence", c.model,
  c.ended_as AS "endedAs", c.http_status AS "httpStatus",
  c.stream_error AS "streamError",
  c.provider_request_id AS "providerRequestId",
  c.provider_message_id AS "providerMessageId",
  c.first_header_ms AS "firstHeaderMs", c.duration_ms AS "durationMs",
  c.started_at::text AS "startedAt"`;

// The calls a sort by time leaves out have no such time to be placed by.
const SORTED = {
  recent: { by: sql`c.started_at`, of: "startedAt", type: sql`timestamptz` },
  longest: { by: sql`c.duration_ms`, of: "durationMs", type: sql`integer` },
  slowest_first_response: {
    by: sql`c.first_header_ms`,
    of: "firstHeaderMs",
    type: sql`integer`,
  },
} as const;

/**
 * One page of the calls the viewer may see, after the row `after` of the page
 * before it. A sort by a time leaves out the calls that have none.
 */
export async function modelCallPage(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter,
  page: { sort: ModelCallSort; after?: ModelCallRow; limit: number },
): Promise<ModelCallRow[]> {
  const { by, of, type } = SORTED[page.sort];
  const last = page.after;
  const from = sql`${last?.[of] ?? null}::${type}`;
  const read = sql`${inReach(reader)} AND ${inPeriod(period)} AND ${ofSession(filter)}
    AND ${and(...Object.values(filters(filter))) ?? sql`true`}
    AND ${by} IS NOT NULL AND ${
      last === undefined
        ? sql`true`
        : sql`${by} <= ${from} AND (${by}, c.exchange_id) < (${from}, ${last.exchangeId})`
    }`;
  const order = sql`ORDER BY ${by} DESC, c.exchange_id DESC LIMIT ${page.limit}`;
  return withoutJit<ModelCallRow>(
    db,
    page.sort === "recent"
      ? // Stops at a page's worth, so each call asks for itself.
        sql`SELECT ${COLUMNS} FROM ${modelCalls} c
          WHERE ${read} AND ${callSeen(db, reader.viewer)} ${order}`
      : sql`WITH asked AS MATERIALIZED (
          SELECT DISTINCT c.session_id, c.conversation_id
          FROM ${modelCalls} c WHERE ${read}
        ), seen AS MATERIALIZED (${placesSeen(db, reader.viewer, sql`asked`)})
        SELECT ${COLUMNS} FROM ${modelCalls} c
        JOIN seen ON seen.place = ${PLACE} WHERE ${read} ${order}`,
  );
}

/** A number a person holds of a call or of what it was part of. */
export type ModelCallNumber =
  | { exchangeId: string }
  | { attemptId: string }
  | { sessionId: string; turnSequence: number }
  | { providerRequestId: string };

function numbered(of: ModelCallNumber): SQL {
  if ("exchangeId" in of) return sql`c.exchange_id = ${of.exchangeId}`;
  if ("providerRequestId" in of) {
    return sql`c.provider_request_id = ${of.providerRequestId}`;
  }
  // Through its session, whose index an attempt has none of its own beside.
  return "attemptId" in of
    ? sql`c.session_id = (SELECT ${attempts.sessionId} FROM ${attempts}
        WHERE ${attempts.id} = ${of.attemptId}) AND c.attempt_id = ${of.attemptId}`
    : sql`c.session_id = ${of.sessionId}::uuid AND c.turn_sequence = ${of.turnSequence}`;
}

/** The calls a number names, of any time, newest first; none it may not see. */
export async function modelCallsNumbered(
  db: Database,
  reader: ModelCallReader,
  of: ModelCallNumber,
  limit: number,
): Promise<ModelCallRow[]> {
  return withoutJit<ModelCallRow>(
    db,
    sql`SELECT ${COLUMNS} FROM ${modelCalls} c
      WHERE ${inReach(reader)} AND ${numbered(of)}
        AND ${callSeen(db, reader.viewer)}
      ORDER BY c.started_at DESC, c.exchange_id DESC LIMIT ${limit}`,
  );
}
