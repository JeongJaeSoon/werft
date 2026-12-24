import {
  MODEL_CALL_END_VALUES,
  MODEL_CALL_REFUSED_STATUSES,
  type ModelCallEnd,
  type ModelCallKind,
  type ModelCallResult,
  type ModelCallStreamError,
  modelCallResultOf,
} from "@werft-ai/contracts";
import { and, inArray, type SQL, sql } from "drizzle-orm";
import { CALL_DAY_WAIT, CALL_SLOW, callDayHours } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { attempts, modelCalls } from "../schema.ts";
import { type AddedDays, readPeriod, seenInDays } from "./model-call-month.ts";
import {
  type Calls,
  inPeriod,
  inReach,
  type ModelCallPeriod,
  type ModelCallReader,
  oneMoment,
  planned,
  seenOnly,
} from "./model-call-reach.ts";

export type ModelCallFilter = {
  results?: readonly ModelCallResult[];
  models?: readonly string[];
  agentIds?: readonly string[];
  connectionIds?: readonly string[];
  kinds?: readonly ModelCallKind[];
  /** The calls that took ten seconds or more, alone. */
  slow?: boolean;
  sessionId?: string;
  conversationId?: string;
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

/**
 * A value of a filter that some call of the period has. `ends` is what it
 * would keep under the other filters, empty when they keep none of its calls.
 */
type Choice<Key> = { key: Key; ends: EndCount[] };

export type ModelCallSummary = {
  /** Every bucket of the period in order, one with no call too. */
  buckets: ({ since: Date; ends: EndCount[]; tokens: Tokens } & Latency)[];
  firstResponse: Latency;
  counts: {
    /** Of the period, whatever the filters keep. */
    all: number;
    /** What each filter would keep, under the others. */
    ends: EndCount[];
    slow: number;
    models: Choice<string>[];
    agents: Choice<string | null>[];
    connections: Choice<string | null>[];
    kinds: Choice<ModelCallKind>[];
  };
};

/** An `error` is taken for the model's; which are refused its status says. */
const endedWith = (results: readonly ModelCallResult[]) =>
  inArray(
    sql`c.ended_as`,
    MODEL_CALL_END_VALUES.filter((end) => {
      const { outcome, reason } = modelCallResultOf({ end, httpStatus: null });
      return results.some((result) => result === (reason ?? outcome));
    }),
  );

const FAILED = endedWith(["busy", "model_error", "interrupted"]);
/** Neither stopped by a person nor of an unknown end: what a ratio is of. */
const KNOWN = sql`NOT ${endedWith(["stopped", "unknown"])}`;

const filters = (filter: ModelCallFilter, slow = CALL_SLOW) => {
  const oneOf = (column: SQL, values: readonly string[] | undefined) =>
    values && inArray(column, [...values]);
  const refused = inArray(sql`c.http_status`, [...MODEL_CALL_REFUSED_STATUSES]);
  return {
    ends:
      filter.results &&
      sql`CASE WHEN ${refused}
        THEN ${filter.results.includes("refused")}::boolean
        ELSE ${endedWith(filter.results)} END`,
    models: oneOf(sql`c.model`, filter.models),
    agents: oneOf(sql`c.agent_id`, filter.agentIds),
    connections: oneOf(sql`c.connection_id`, filter.connectionIds),
    kinds: oneOf(sql`c.kind`, filter.kinds),
    slow: filter.slow ? slow : undefined,
  };
};

const inPlace = ({ sessionId, conversationId }: ModelCallFilter) =>
  and(
    sessionId === undefined
      ? undefined
      : sql`c.session_id = ${sessionId}::uuid`,
    conversationId === undefined
      ? undefined
      : sql`c.conversation_id = ${conversationId}::uuid`,
  );

// To ten milliseconds, so that a period's calls share few enough waits to be
// counted by them: sorting each call's own takes longer than all the rest.
const waitOf = ({ daily }: ModelCallPeriod) =>
  daily ? CALL_DAY_WAIT : sql`(c.first_header_ms + 5) / 10 * 10`;

/** Of `waits` (`ms`, `calls`) by `key`: the calls up to each wait, and all. */
const ranked = (waits: SQL, key: SQL): SQL =>
  sql`SELECT ${key}, ms, sum(calls) OVER (PARTITION BY ${key} ORDER BY ms) AS upto,
      sum(calls) OVER (PARTITION BY ${key}) AS total
    FROM ${waits}`;

type SummaryRow = {
  part:
    | "bucket"
    | "tokens"
    | "all"
    | "slow"
    | "ends"
    | "models"
    | "agents"
    | "connections"
    | "kinds"
    | "wait"
    | "unlike";
  bucket: number | null;
  ended_as: ModelCallEnd;
  http_status: number | null;
  key: string | null;
  /** The tokens of the kind `key`, of a `tokens` row. */
  calls: string | number | null;
  p50: number | null;
  p95: number | null;
};

/**
 * What the viewer may see of a period: its calls by how they ended and the
 * wait for the first response in `count` equal buckets, the days of a daily
 * one, and what each filter would keep. `onUnlike` is told when its days
 * added up were not to be trusted, and the calls were read instead.
 */
export async function modelCallSummary(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter,
  count: number,
  onUnlike?: () => void,
): Promise<ModelCallSummary> {
  const since = period.since.getTime();
  const width = (period.until.getTime() - since) / count;
  const bucket = sql`width_bucket(date_part('epoch', c.ended_at),
    ${since / 1_000}::float8, ${period.until.getTime() / 1_000}::float8, ${count}::integer)`;
  const day = sql`(c.day - ${period.since.toISOString()}::date + 1)`;
  const kept = filters(filter, sql`c.slow`);
  const all = and(...Object.values(kept)) ?? sql`true`;
  const besides = (own: keyof typeof kept) =>
    and(...Object.values({ ...kept, [own]: undefined })) ?? sql`true`;
  const choices = (
    part: "models" | "agents" | "connections" | "kinds",
    key: SQL,
  ) => sql`
    SELECT ${part}, NULL::integer, c.ended_as, c.http_status, ${key},
      sum(c.calls) FILTER (WHERE ${besides(part)}), NULL::integer, NULL::integer
    FROM cube c GROUP BY ${key}, c.ended_as, c.http_status`;
  // The calls are read twice on purpose: as two grouping sets of one reading,
  // the planner sorts a month of them on disk, which takes longer than the
  // second read.
  const fromCalls = ({ from, where }: Calls) => sql`cube AS MATERIALIZED (
      SELECT ${bucket} AS bucket, c.ended_as,
        CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
        c.model, c.agent_id, c.connection_id, c.kind, ${CALL_SLOW} AS slow,
        count(*) AS calls,
        sum(c.input_tokens) AS input, sum(c.output_tokens) AS output,
        sum(c.cache_creation_input_tokens) AS created,
        sum(c.cache_read_input_tokens) AS read
      FROM ${from} WHERE ${where} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    ), waits AS MATERIALIZED (
      SELECT ${bucket} AS bucket, ${waitOf(period)} AS ms, count(*) AS calls
      FROM ${from}
      WHERE ${where} AND ${and(...Object.values(filters(filter))) ?? sql`true`}
        AND c.first_header_ms IS NOT NULL GROUP BY 1, 2
    )`;
  // Of what nothing is left once the hidden calls are taken away, not even
  // the name is; a count below zero is kept, to be found out.
  const fromDays = ({
    sums,
  }: AddedDays) => sql`tally AS MATERIALIZED (${sums(period)}
    ), cube AS MATERIALIZED (
      SELECT ${day} AS bucket, c.ended_as, c.http_status, c.model, c.agent_id,
        c.connection_id, c.kind, c.slow, sum(c.calls) AS calls,
        sum(c.input_tokens) AS input, sum(c.output_tokens) AS output,
        sum(c.cache_creation_input_tokens) AS created,
        sum(c.cache_read_input_tokens) AS read,
        COALESCE(sum(c.calls) FILTER (WHERE c.added), 0) AS added
      FROM tally c GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
      HAVING sum(c.calls) <> 0 OR sum(c.calls) FILTER (WHERE c.added) < 0
    ), waits AS MATERIALIZED (
      SELECT ${day} AS bucket, c.wait_ms AS ms, sum(c.calls) AS calls
      FROM tally c WHERE ${all} AND c.wait_ms IS NOT NULL
      GROUP BY 1, 2 HAVING sum(c.calls) <> 0
    )`;
  const figures = async (
    tx: Database,
    { calls, days }: { calls: Calls; days?: AddedDays },
  ) => {
    const rows = await planned<SummaryRow>(
      tx,
      sql`WITH ${days ? fromDays(days) : fromCalls(calls)}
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
    UNION ALL
    SELECT 'slow', NULL, NULL, NULL, NULL, sum(c.calls), NULL, NULL
    FROM cube c WHERE ${besides("slow")} AND c.slow
    UNION ALL
    SELECT 'all', NULL, NULL, NULL, NULL, sum(c.calls), NULL, NULL FROM cube c
    UNION ALL ${choices("models", sql`c.model`)}
    UNION ALL ${choices("agents", sql`c.agent_id::text`)}
    UNION ALL ${choices("connections", sql`c.connection_id`)}
    UNION ALL ${choices("kinds", sql`c.kind`)}
    UNION ALL
    SELECT 'wait', bucket, NULL, NULL, NULL, max(total),
      min(ms) FILTER (WHERE upto >= total * 0.5),
      min(ms) FILTER (WHERE upto >= total * 0.95)
    FROM (${ranked(
      sql`(SELECT bucket, ms, sum(calls) AS calls FROM waits
        GROUP BY GROUPING SETS ((bucket, ms), (ms))) every`,
      sql`bucket`,
    )}) waited
    GROUP BY bucket
    ${
      days &&
      sql`UNION ALL SELECT 'unlike', NULL, NULL, NULL, NULL,
        (SELECT count(*) FROM cube WHERE added < 0)
        + (SELECT count(*) FROM waits WHERE calls < 0)
        + ${days.unlike(sql`SELECT bucket, added FROM cube`, period, day)}, NULL, NULL`
    }
    ORDER BY part, bucket, key, ended_as, http_status`,
    );
    const unlike = rows.find((row) => row.part === "unlike");
    return { rows, unlike: Number(unlike?.calls ?? 0) };
  };
  const rows = await readPeriod(db, reader, period, figures, {
    among: inPlace(filter),
    ...(onUnlike && { onUnlike }),
  });
  const of = (part: (typeof rows)[number]["part"]) =>
    rows.filter((row) => row.part === part);
  const endCount = (row: (typeof rows)[number]): EndCount => ({
    endedAs: row.ended_as,
    httpStatus: row.http_status,
    calls: Number(row.calls),
  });
  const callsOf = (part: "all" | "slow") => Number(of(part)[0]?.calls ?? 0);
  const choicesOf = <Key extends string | null>(
    part: "models" | "agents" | "connections" | "kinds",
  ): Choice<Key>[] => {
    const ends = new Map<Key, EndCount[]>();
    for (const row of of(part)) {
      const key = row.key as Key;
      const kept = ends.get(key) ?? [];
      if (row.calls !== null) kept.push(endCount(row));
      ends.set(key, kept);
    }
    return [...ends].map(([key, ends]) => ({ key, ends }));
  };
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
      all: callsOf("all"),
      ends: of("ends").map(endCount),
      slow: callsOf("slow"),
      models: choicesOf("models"),
      agents: choicesOf("agents"),
      connections: choicesOf("connections"),
      kinds: choicesOf("kinds"),
    },
  };
}

/** The median time those calls took, to a tenth of a second. */
export async function modelCallTook(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter,
): Promise<number | null> {
  const read = await seenOnly(
    db,
    reader,
    sql`${await inReach(db, reader)} AND ${inPeriod(period)}
      AND ${and(inPlace(filter), ...Object.values(filters(filter))) ?? sql`true`}
      AND c.duration_ms IS NOT NULL`,
  );
  const [row] = await planned<{ ms: number | null }>(
    db,
    sql`SELECT min(ms) FILTER (WHERE upto >= total * 0.5) AS ms FROM (${ranked(
      sql`(SELECT 1 AS one, (c.duration_ms + 50) / 100 * 100 AS ms, count(*) AS calls
        FROM ${modelCalls} c WHERE ${read} GROUP BY 2) took`,
      sql`one`,
    )}) waited`,
  );
  return row?.ms ?? null;
}

/** `calls` are those whose end is known: what a share of them is of. */
type Failures = { calls: number; busy: number; failed: number };

/** Its times are as the database writes them. */
export type ModelCallHealth = {
  connections: ({
    connectionId: string;
    /** With those of an unknown end. */
    every: number;
    p50Ms: number | null;
  } & Failures)[];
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

type HealthRow = {
  part: "hour" | "model" | "connection" | "unlike";
  connection_id: string;
  model: string;
  at: string | null;
  calls: string | number;
  busy: string | number;
  failed: string | number;
  every: string | number;
  since: string | number;
  p50: number | null;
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
  onUnlike?: () => void,
): Promise<ModelCallHealth> {
  const sumOf = (some: SQL) =>
    sql`COALESCE(sum(c.calls) FILTER (WHERE ${some}), 0)`;
  const failures = sql`${sumOf(KNOWN)} AS calls,
    ${sumOf(sql`c.ended_as = 'busy'`)} AS busy, ${sumOf(FAILED)} AS failed`;
  const figures = async (
    tx: Database,
    { calls: { from, where }, days }: { calls: Calls; days?: AddedDays },
  ) => {
    const tally =
      days?.hours ??
      sql`SELECT every.*, NULL::boolean AS added FROM (${callDayHours(
        sql`(SELECT * FROM ${from} WHERE ${where}) c`,
        1,
      )}) every`;
    // A part of the period that is not of whole days is read from its calls.
    const pickedDays = picked.daily ? days : undefined;
    const waits = pickedDays
      ? sql`SELECT c.connection_id, c.model, c.ended_as, c.wait_ms AS ms, c.calls, c.added
          FROM (${pickedDays.sums(picked)}) c`
      : sql`SELECT c.connection_id, c.model, c.ended_as, ${waitOf(picked)}, 1, NULL::boolean
          FROM ${from} WHERE ${where} AND ${inPeriod(picked)}`;
    const left = sql`sum(calls) AS calls,
      COALESCE(sum(calls) FILTER (WHERE added), 0) AS added`;
    const any = sql`HAVING sum(calls) <> 0 OR sum(calls) FILTER (WHERE added) < 0`;
    const rows = await planned<HealthRow>(
      tx,
      // The hours after a failure's own are added up whole; the calls of the
      // hour it was in are read again, for its time and those after it.
      sql`WITH ends AS MATERIALIZED (
      SELECT hour, connection_id, model, ended_as, ${left}
      FROM (${tally}) tally GROUP BY 1, 2, 3, 4 ${any}
    ), waits AS MATERIALIZED (
      SELECT connection_id, model, ended_as, ms, ${left}
      FROM (${waits}) every(connection_id, model, ended_as, ms, calls, added)
      GROUP BY 1, 2, 3, 4 ${any}
    ), hours AS MATERIALIZED (
      SELECT c.connection_id, c.model, c.hour, ${failures},
        ${sumOf(sql`c.ended_as = 'succeeded'`)} AS succeeded
      FROM ends c WHERE c.connection_id IS NOT NULL GROUP BY 1, 2, 3
    ), picked AS (
      SELECT c.connection_id, c.model, sum(c.calls) AS every, ${failures}
      FROM waits c GROUP BY 1, 2
    ), models AS MATERIALIZED (
      SELECT m.connection_id, m.model, m.hour, p.every, p.calls, p.busy, p.failed,
        (SELECT max(c.ended_at) FROM ${from}
          WHERE ${where} AND c.connection_id = m.connection_id AND c.model = m.model
            AND ${FAILED} AND c.ended_at >= m.hour
            AND c.ended_at < m.hour + interval '1 hour') AS at
      FROM (SELECT connection_id, model, max(hour) FILTER (WHERE failed > 0) AS hour
        FROM hours GROUP BY 1, 2) m
      LEFT JOIN picked p USING (connection_id, model)
    )
    SELECT 'hour' AS part, connection_id, model, hour::text AS at, calls, busy,
      failed, 0 AS every, 0 AS since, NULL::integer AS p50
    FROM hours WHERE busy >= 2 AND busy * 5 > calls
    UNION ALL
    SELECT 'model', m.connection_id, m.model, m.at::text, m.calls, m.busy,
      m.failed, 0, (SELECT COALESCE(sum(h.succeeded), 0) FROM hours h
        WHERE h.connection_id = m.connection_id AND h.model = m.model AND h.hour > m.hour)
      + (SELECT count(*) FROM ${from}
        WHERE ${where} AND c.connection_id = m.connection_id AND c.model = m.model
          AND c.ended_as = 'succeeded' AND c.ended_at > m.at
          AND c.ended_at < m.hour + interval '1 hour'),
      NULL
    FROM models m
    UNION ALL
    SELECT 'connection', m.connection_id, NULL, NULL, sum(m.calls), sum(m.busy),
      sum(m.failed), sum(m.every), 0, (SELECT min(ms) FROM (${ranked(
        sql`(SELECT connection_id, ms, sum(calls) AS calls FROM waits
          WHERE ms IS NOT NULL GROUP BY 1, 2) every`,
        sql`connection_id`,
      )}) waited
        WHERE waited.connection_id = m.connection_id AND upto >= total * 0.5)
    FROM models m GROUP BY m.connection_id
    ${
      days &&
      sql`UNION ALL SELECT 'unlike', NULL, NULL, NULL,
        (SELECT count(*) FROM ends WHERE added < 0)
        + (SELECT count(*) FROM waits WHERE added < 0)
        + ${days.unlike(
          sql`SELECT (hour AT TIME ZONE 'UTC')::date, added FROM ends`,
          period,
          sql`c.day`,
        )}
        + ${pickedDays?.unlike(sql`SELECT 0, added FROM waits`, picked, sql`0`) ?? sql`0`},
        0, 0, 0, 0, NULL`
    }
    ORDER BY part, connection_id, model, at`,
    );
    const unlike = rows.find((row) => row.part === "unlike");
    return { rows, unlike: Number(unlike?.calls ?? 0) };
  };
  const rows = await readPeriod(
    db,
    reader,
    period,
    figures,
    onUnlike && { onUnlike },
  );
  const of = (part: HealthRow["part"]) =>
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
      every: Number(row.every),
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
    sql`${await inReach(db, reader)} AND ${inPeriod({ since, until })}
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
  const read = sql`${await inReach(db, reader)} AND ${inPeriod(period)}
    AND ${and(inPlace(filter), ...Object.values(filters(filter))) ?? sql`true`}
    AND ${by} IS NOT NULL AND ${
      last === undefined
        ? sql`true`
        : sql`${by} <= ${from} AND (${by}, c.exchange_id) < (${from}, ${last.exchangeId})`
    }`;
  const first = (rows: number) =>
    sql`ORDER BY ${by} DESC, c.exchange_id DESC LIMIT ${rows}`;
  const pageOf = async (calls: SQL, shared: boolean) =>
    planned<ModelCallRow>(
      db,
      sql`SELECT ${COLUMNS} FROM ${calls}
        WHERE ${await seenOnly(db, reader, read, { from: calls, shared })}
        ${first(page.limit)}`,
      shared && page.sort !== "recent",
    );
  if (page.sort === "recent") {
    // Most pages fill from the newest calls, without a look at the period.
    const rows = await pageOf(
      sql`(SELECT * FROM ${modelCalls} c WHERE ${read} ${first(NEWEST)}) c`,
      false,
    );
    if (rows.length === page.limit) return rows;
  }
  if (reader.agentIds === null && inPlace(filter) === undefined) {
    // For one who sees little, a look at each call of the period is long.
    const rows = await oneMoment(db, async (tx) => {
      const seen = await seenInDays(tx, reader, period);
      return (
        seen &&
        planned<ModelCallRow>(
          tx,
          sql`SELECT ${COLUMNS} FROM ${seen.from}
            WHERE ${seen.where} AND ${read} ${first(page.limit)}`,
        )
      );
    });
    if (rows !== null) return rows;
  }
  return pageOf(sql`${modelCalls} c`, true);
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
    sql`${await inReach(db, reader)} AND ${numbered(of)}`,
    { shared: false },
  );
  return planned<ModelCallRow>(
    db,
    sql`SELECT ${COLUMNS} FROM ${modelCalls} c WHERE ${read}
      ORDER BY c.ended_at DESC, c.exchange_id DESC LIMIT ${limit}`,
    false,
  );
}
