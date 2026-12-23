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

/** By when a call ended, from `since` up to `until`. */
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
  /** Which of its turn's calls it was, by when each ended; from 1. */
  turnCall: number | null;
  model: string;
  endedAs: ModelCallEnd;
  httpStatus: number | null;
  streamError: ModelCallStreamError | null;
  providerRequestId: string | null;
  providerMessageId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
  /** The four added up. */
  tokens: number | null;
  firstHeaderMs: number | null;
  durationMs: number | null;
  /** As the database writes it, to the microsecond a page goes on from. */
  endedAt: string;
};

export type ModelCallSort =
  | "recent"
  | "longest"
  | "slowest_first_response"
  | "most_tokens";

type EndCount = {
  endedAs: ModelCallEnd;
  /** Told for an `error` alone, whose reason it decides. */
  httpStatus: number | null;
  calls: number;
};
/** To ten milliseconds. */
type Latency = { p50Ms: number | null; p95Ms: number | null };
/** Of the calls whose answer began. */
type Tokens = {
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
};

export type ModelCallSummary = {
  /** Every bucket of the period in order, one with no call too. */
  buckets: ({ since: Date; ends: EndCount[]; tokens: Tokens } & Latency)[];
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
  sql`c.ended_at >= ${at(since)} AND c.ended_at < ${at(until)}`;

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

const listed = (ids: (string | null)[]): SQL =>
  sql`${sql.param(ids.filter((id) => id !== null))}::uuid[]`;

/**
 * The planner takes a month's calls for far more groups than they make. So it
 * would compile the plan, which takes longer than the read, spill the groups
 * to disk, and sort for one page without its workers.
 */
const planned = <T>(db: Database, statement: SQL, shared = false) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    await tx.execute(sql`SET LOCAL work_mem = '32MB'`);
    if (shared) {
      await tx.execute(sql`SET LOCAL parallel_setup_cost = 0`);
      await tx.execute(sql`SET LOCAL parallel_tuple_cost = 0`);
    }
    return rowsOf<T>(await tx.execute(statement));
  });

/**
 * `read`, kept to the calls whose session or conversation the viewer may see;
 * one that names neither is hidden. Every figure and list is of these alone,
 * so no number tells that a hidden call is there. Asked once a place, and in
 * statements of their own: joined to the calls, the rule is asked of far more
 * than those read. `calls` are those `read` is of, as `c`.
 */
async function seenOnly(
  db: Database,
  { viewer }: ModelCallReader,
  read: SQL,
  calls = sql`${modelCalls} c`,
): Promise<SQL> {
  const asked = await planned<{
    session: string | null;
    conversation: string | null;
  }>(
    db,
    sql`SELECT c.session_id AS session,
        CASE WHEN c.session_id IS NULL THEN c.conversation_id END AS conversation
      FROM ${calls} WHERE ${read} GROUP BY 1, 2`,
  );
  const places = await planned<{ place: string }>(
    db,
    sql`SELECT ${sessions.id} AS place FROM ${sessions}
      WHERE ${sessions.id} = ANY(${listed(asked.map((of) => of.session))})
        AND ${sessionVisibleTo(db, viewer)} AND NOT ${sessionCleanedUp(sessions.id)}
      UNION ALL
      SELECT place FROM unnest(${listed(asked.map((of) => of.conversation))}) place
      WHERE ${conversationVisibleTo(viewer, sql`place`)}`,
  );
  return sql`${read} AND COALESCE(c.session_id, c.conversation_id)
    = ANY(${listed(places.map(({ place }) => place))})`;
}

// To ten milliseconds, so that a period's calls share few enough waits to be
// counted by them: sorting each call's own takes longer than all the rest.
const WAIT = sql`(c.first_header_ms + 5) / 10 * 10`;

/** Of `waits` (`ms`, `calls`) by `key`: the calls up to each wait, and all. */
const ranked = (waits: SQL, key: SQL): SQL =>
  sql`SELECT ${key}, ms, sum(calls) OVER (PARTITION BY ${key} ORDER BY ms) AS upto,
      sum(calls) OVER (PARTITION BY ${key}) AS total
    FROM ${waits}`;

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
  const bucket = sql`width_bucket(date_part('epoch', c.ended_at),
    ${since / 1_000}::float8, ${period.until.getTime() / 1_000}::float8, ${count}::integer)`;
  const read = await seenOnly(
    db,
    reader,
    sql`${inReach(reader)} AND ${inPeriod(period)} AND ${ofSession(filter)}`,
  );
  const kept = filters(filter);
  const all = and(...Object.values(kept)) ?? sql`true`;
  const besides = (own: keyof typeof kept) =>
    and(...Object.values({ ...kept, [own]: undefined })) ?? sql`true`;
  const choices = (part: "models" | "agents" | "connections", key: SQL) => sql`
    SELECT ${part}, NULL::integer, NULL, NULL::integer, ${key}, sum(c.calls),
      NULL::integer, NULL::integer
    FROM cube c WHERE ${besides(part)} GROUP BY ${key}`;
  const rows = await planned<{
    part:
      | "bucket"
      | "tokens"
      | "ends"
      | "models"
      | "agents"
      | "connections"
      | "wait";
    bucket: number | null;
    ended_as: ModelCallEnd;
    http_status: number | null;
    key: string | null;
    /** The tokens of the kind `key`, of a `tokens` row. */
    calls: string | number | null;
    p50: number | null;
    p95: number | null;
  }>(
    db,
    // Reading the calls takes most of the time: both sets come of one reading.
    sql`WITH counted AS MATERIALIZED (
      SELECT grouping(c.ms) = 0 AS of_wait, c.bucket, c.ms, c.ended_as,
        c.http_status, c.model, c.agent_id, c.connection_id, count(*) AS calls,
        sum(c.input_tokens) AS input, sum(c.output_tokens) AS output,
        sum(c.cache_creation_input_tokens) AS created,
        sum(c.cache_read_input_tokens) AS read
      FROM (
        SELECT ${bucket} AS bucket, CASE WHEN ${all} THEN ${WAIT} END AS ms,
          c.ended_as, CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
          c.model, c.agent_id, c.connection_id, c.input_tokens, c.output_tokens,
          c.cache_creation_input_tokens, c.cache_read_input_tokens
        FROM ${modelCalls} c WHERE ${read}
      ) c
      GROUP BY GROUPING SETS ((c.bucket, c.ms),
        (c.bucket, c.ended_as, c.http_status, c.model, c.agent_id, c.connection_id))
    ), cube AS (SELECT * FROM counted WHERE NOT of_wait)
    SELECT 'bucket' AS part, c.bucket, c.ended_as, c.http_status,
      NULL::text AS key, sum(c.calls) AS calls,
      NULL::integer AS p50, NULL::integer AS p95
    FROM cube c WHERE ${all} GROUP BY c.bucket, c.ended_as, c.http_status
    UNION ALL
    SELECT 'tokens', c.bucket, NULL, NULL, used.kind, sum(used.tokens), NULL, NULL
    FROM cube c CROSS JOIN LATERAL (VALUES ('input', c.input),
      ('output', c.output), ('cacheCreation', c.created), ('cacheRead', c.read)
    ) used(kind, tokens)
    WHERE ${all} GROUP BY c.bucket, used.kind
    UNION ALL
    SELECT 'ends', NULL, c.ended_as, c.http_status, NULL, sum(c.calls), NULL, NULL
    FROM cube c WHERE ${besides("ends")} GROUP BY c.ended_as, c.http_status
    UNION ALL ${choices("models", sql`c.model`)}
    UNION ALL ${choices("agents", sql`c.agent_id::text`)}
    UNION ALL ${choices("connections", sql`c.connection_id`)}
    UNION ALL
    SELECT 'wait', bucket, NULL, NULL, NULL, max(total),
      min(ms) FILTER (WHERE upto >= total * 0.5),
      min(ms) FILTER (WHERE upto >= total * 0.95)
    FROM (${ranked(
      sql`(SELECT bucket, ms, sum(calls) AS calls FROM counted
        WHERE of_wait AND ms IS NOT NULL GROUP BY GROUPING SETS ((bucket, ms), (ms))) every`,
      sql`bucket`,
    )}) waited
    GROUP BY bucket`,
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
  const used = new Map(
    of("tokens").map((row) => [`${row.bucket} ${row.key}`, Number(row.calls)]),
  );
  const tokens = (nth: number, kind: keyof Tokens) =>
    used.get(`${nth} ${kind}`) ?? 0;
  const waits = new Map(of("wait").map((row) => [row.bucket, row]));
  const latency = (nth: number | null): Latency => ({
    p50Ms: waits.get(nth)?.p50 ?? null,
    p95Ms: waits.get(nth)?.p95 ?? null,
  });
  return {
    buckets: Array.from({ length: count }, (_, index) => ({
      since: new Date(since + index * width),
      ends: of("bucket")
        .filter((row) => row.bucket === index + 1)
        .map(endCount),
      tokens: {
        input: tokens(index + 1, "input"),
        output: tokens(index + 1, "output"),
        cacheCreation: tokens(index + 1, "cacheCreation"),
        cacheRead: tokens(index + 1, "cacheRead"),
      },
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

type Failures = { calls: number; busy: number; failed: number };

/** Its times are as the database writes them. */
export type ModelCallHealth = {
  connections: ({ connectionId: string; p50Ms: number | null } & Failures)[];
  models: ({
    connectionId: string;
    model: string;
    /** Of the whole period, as are the calls that succeeded since. */
    lastFailedAt: string | null;
    succeededSince: number;
  } & Failures)[];
  /** The hours, each from the hour sharp, a connection's model was busy in. */
  busyHours: ({
    connectionId: string;
    model: string;
    hour: string;
  } & Failures)[];
};

/**
 * How each connection did, by every call the viewer may see: no filter
 * narrows it. Counts and the median first response are of `picked`, a part of
 * the period; busy hours and what came after a failure are of all of it. An
 * hour is busy when a model turned away two calls or more, over one in five.
 */
export async function modelCallHealth(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  picked: ModelCallPeriod = period,
): Promise<ModelCallHealth> {
  const read = await seenOnly(
    db,
    reader,
    sql`${inReach(reader)} AND ${inPeriod(period)} AND c.connection_id IS NOT NULL`,
  );
  const failed = inArray(sql`c.ended_as`, endsOf(["failed", "interrupted"]));
  const within = inPeriod(picked);
  const rows = await planned<{
    part: "hour" | "model" | "connection";
    connection_id: string;
    model: string;
    at: string | null;
    calls: string | number;
    busy: string | number;
    failed: string | number;
    since: string | number;
    p50: number | null;
  }>(
    db,
    // The hours after a failure's own are added up whole; the calls of the
    // hour it was in are read again, to count those after it.
    sql`WITH counted AS MATERIALIZED (
      SELECT grouping(c.ms) = 0 AS of_wait, c.ms, c.connection_id, c.model,
        c.hour, count(*) AS calls,
        count(*) FILTER (WHERE c.ended_as = 'busy') AS busy,
        count(*) FILTER (WHERE ${failed}) AS failed,
        count(*) FILTER (WHERE c.ended_as = 'succeeded') AS succeeded,
        max(c.ended_at) FILTER (WHERE ${failed}) AS failed_at,
        count(*) FILTER (WHERE ${within}) AS picked,
        count(*) FILTER (WHERE ${within} AND c.ended_as = 'busy') AS picked_busy,
        count(*) FILTER (WHERE ${within} AND ${failed}) AS picked_failed
      FROM (
        SELECT c.connection_id, c.model, c.ended_as, c.ended_at,
          date_trunc('hour', c.ended_at, 'UTC') AS hour,
          CASE WHEN ${within} THEN ${WAIT} END AS ms
        FROM ${modelCalls} c WHERE ${read}
      ) c
      GROUP BY GROUPING SETS ((c.connection_id, c.ms), (c.connection_id, c.model, c.hour))
    ), hours AS (SELECT * FROM counted WHERE NOT of_wait
    ), models AS (
      SELECT connection_id, model, max(failed_at) AS at, sum(picked) AS calls,
        sum(picked_busy) AS busy, sum(picked_failed) AS failed
      FROM hours GROUP BY 1, 2
    )
    SELECT 'hour' AS part, connection_id, model, hour::text AS at, calls, busy,
      failed, 0 AS since, NULL::integer AS p50
    FROM hours WHERE busy >= 2 AND busy * 5 > calls
    UNION ALL
    SELECT 'model', m.connection_id, m.model, m.at::text, m.calls, m.busy, m.failed,
      (SELECT COALESCE(sum(h.succeeded), 0) FROM hours h
        WHERE h.connection_id = m.connection_id AND h.model = m.model AND h.hour > m.at)
      + (SELECT count(*) FROM ${modelCalls} c
        WHERE ${read} AND c.connection_id = m.connection_id AND c.model = m.model
          AND c.ended_as = 'succeeded' AND c.ended_at > m.at
          AND c.ended_at < date_trunc('hour', m.at, 'UTC') + interval '1 hour'),
      NULL
    FROM models m
    UNION ALL
    SELECT 'connection', m.connection_id, NULL, NULL, sum(m.calls), sum(m.busy),
      sum(m.failed), 0, (SELECT min(ms) FROM (${ranked(
        sql`(SELECT * FROM counted WHERE of_wait AND ms IS NOT NULL) every`,
        sql`connection_id`,
      )}) waited
        WHERE waited.connection_id = m.connection_id AND upto >= total * 0.5)
    FROM models m GROUP BY m.connection_id
    ORDER BY part, connection_id, model, at`,
  );
  const of = (part: (typeof rows)[number]["part"]) =>
    rows.filter((row) => row.part === part);
  const counts = (row: (typeof rows)[number]) => ({
    connectionId: row.connection_id,
    calls: Number(row.calls),
    busy: Number(row.busy),
    failed: Number(row.failed),
  });
  return {
    connections: of("connection").map((row) => ({
      ...counts(row),
      p50Ms: row.p50,
    })),
    models: of("model").map((row) => ({
      ...counts(row),
      model: row.model,
      lastFailedAt: row.at,
      succeededSince: Number(row.since),
    })),
    busyHours: of("hour").map((row) => ({
      ...counts(row),
      model: row.model,
      hour: row.at ?? "",
    })),
  };
}

const USUAL_MS = 7 * 86_400_000;

/**
 * What a call on this connection and model usually takes: the medians of the
 * calls that succeeded in the seven days before `until`, of those the viewer
 * may see.
 */
export async function modelCallUsual(
  db: Database,
  reader: ModelCallReader,
  { connectionId, model }: { connectionId: string; model: string },
  until: Date,
): Promise<{
  calls: number;
  firstResponseMs: number | null;
  /** From the first response to the answer's end. */
  answerMs: number | null;
  /** Of a call's input tokens, those read from the cache: 0 to 1. */
  cacheRead: number | null;
}> {
  const since = new Date(until.getTime() - USUAL_MS);
  const read = await seenOnly(
    db,
    reader,
    sql`${inReach(reader)} AND ${inPeriod({ since, until })}
      AND c.connection_id = ${connectionId} AND c.model = ${model}
      AND c.ended_as = 'succeeded'`,
  );
  const [row] = await planned<{
    calls: number;
    first: number | null;
    answer: number | null;
    cached: number | null;
  }>(
    db,
    sql`SELECT count(*)::integer AS calls,
        percentile_disc(0.5) WITHIN GROUP (ORDER BY c.first_header_ms) AS first,
        percentile_disc(0.5) WITHIN GROUP (ORDER BY c.duration_ms - c.first_header_ms) AS answer,
        percentile_disc(0.5) WITHIN GROUP (ORDER BY c.cache_read_input_tokens::float8
          / NULLIF(c.input_tokens + c.cache_creation_input_tokens
            + c.cache_read_input_tokens, 0)) AS cached
      FROM ${modelCalls} c WHERE ${read}`,
  );
  return {
    calls: row?.calls ?? 0,
    firstResponseMs: row?.first ?? null,
    answerMs: row?.answer ?? null,
    cacheRead: row?.cached ?? null,
  };
}

const ALL_TOKENS = sql`(c.input_tokens + c.output_tokens
  + c.cache_creation_input_tokens + c.cache_read_input_tokens)`;

const COLUMNS = sql`c.exchange_id AS "exchangeId", c.kind,
  c.agent_id AS "agentId", c.connection_id AS "connectionId",
  c.session_id AS "sessionId", c.conversation_id AS "conversationId",
  c.attempt_id AS "attemptId", c.turn_sequence AS "turnSequence",
  CASE WHEN c.kind = 'session' AND c.turn_sequence IS NOT NULL THEN (
    SELECT count(*)::integer FROM ${modelCalls} o
    WHERE o.session_id = c.session_id
      AND o.kind = 'session' AND o.turn_sequence = c.turn_sequence
      AND (o.ended_at, o.exchange_id) <= (c.ended_at, c.exchange_id)
  ) END AS "turnCall", c.model,
  c.ended_as AS "endedAs", c.http_status AS "httpStatus",
  c.stream_error AS "streamError",
  c.provider_request_id AS "providerRequestId",
  c.provider_message_id AS "providerMessageId",
  c.input_tokens AS "inputTokens", c.output_tokens AS "outputTokens",
  c.cache_creation_input_tokens AS "cacheCreationInputTokens",
  c.cache_read_input_tokens AS "cacheReadInputTokens", ${ALL_TOKENS} AS tokens,
  c.first_header_ms AS "firstHeaderMs", c.duration_ms AS "durationMs",
  c.ended_at::text AS "endedAt"`;

/** How many of the newest calls a page is looked for in first. */
const NEWEST = 1_000;

const SORTED = {
  most_tokens: { by: ALL_TOKENS, of: "tokens", type: sql`integer` },
  recent: { by: sql`c.ended_at`, of: "endedAt", type: sql`timestamptz` },
  longest: { by: sql`c.duration_ms`, of: "durationMs", type: sql`integer` },
  slowest_first_response: {
    by: sql`c.first_header_ms`,
    of: "firstHeaderMs",
    type: sql`integer`,
  },
} as const;

/**
 * One page of the calls the viewer may see, after the row `after` of the page
 * before it. A sort leaves out the calls that have nothing to be placed by.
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
  const first = (rows: number) =>
    sql`ORDER BY ${by} DESC, c.exchange_id DESC LIMIT ${rows}`;
  const pageOf = async (calls?: SQL) =>
    planned<ModelCallRow>(
      db,
      sql`SELECT ${COLUMNS} FROM ${calls ?? sql`${modelCalls} c`}
        WHERE ${await seenOnly(db, reader, read, calls)} ${first(page.limit)}`,
      page.sort !== "recent",
    );
  if (page.sort === "recent") {
    // Most pages fill from the newest calls, without a look at the period.
    const rows = await pageOf(
      sql`(SELECT * FROM ${modelCalls} c WHERE ${read} ${first(NEWEST)}) c`,
    );
    if (rows.length === page.limit) return rows;
  }
  return pageOf();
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
  const read = await seenOnly(
    db,
    reader,
    sql`${inReach(reader)} AND ${numbered(of)}`,
  );
  return planned<ModelCallRow>(
    db,
    sql`SELECT ${COLUMNS} FROM ${modelCalls} c WHERE ${read}
      ORDER BY c.ended_at DESC, c.exchange_id DESC LIMIT ${limit}`,
  );
}
