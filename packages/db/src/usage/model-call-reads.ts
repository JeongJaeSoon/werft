import {
  MODEL_CALL_END_VALUES,
  MODEL_CALL_REFUSED_STATUSES,
  type ModelCallEnd,
  type ModelCallResult,
  modelCallResultOf,
} from "@werft-ai/contracts";
import type {
  ModelCallChoice,
  ModelCallEndCount,
  ModelCallFilter,
  ModelCallHealth,
  ModelCallLatency,
  ModelCallNumber,
  ModelCallPeriod,
  ModelCallReader,
  ModelCallRow,
  ModelCallSort,
  ModelCallSummary,
  ModelCallTokens,
  ModelCallUsual,
} from "@werft-ai/platform";
import { and, inArray, type SQL, sql } from "drizzle-orm";
import { CALL_DAY_WAIT, CALL_HOUR, CALL_SLOW } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  conversationCalls,
  executions,
  modelCalls,
} from "../schema.ts";
import {
  type AddedDays,
  named,
  readPeriod,
  seenInDays,
  wantedOf,
} from "./model-call-month.ts";
import {
  type Calls,
  inPeriod,
  inReach,
  oneMoment,
  planned,
  seenOnly,
} from "./model-call-reach.ts";

/** An `error` is taken for the model's; which are refused its status says. */
const endedWith = (results: readonly ModelCallResult[]) =>
  inArray(
    sql`c.ended_as`,
    MODEL_CALL_END_VALUES.filter((end) => {
      const { outcome, reason } = modelCallResultOf({ end, httpStatus: null });
      return results.some((result) => result === (reason ?? outcome));
    }),
  );

export const FAILED = endedWith(["busy", "model_error", "interrupted"]);
/** Neither stopped by a person nor of an unknown end: what a ratio is of. */
export const KNOWN = sql`NOT ${endedWith(["stopped", "unknown"])}`;

const DAY_MS = 86_400_000;

const filters = (
  { hiddenAgentIds }: ModelCallReader,
  filter: ModelCallFilter,
  slow = CALL_SLOW,
) => {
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
    // One not named to the reader keeps what one there is none of does.
    agents: oneOf(
      sql`c.agent_id`,
      filter.agentIds?.filter(
        (id) => !hiddenAgentIds.includes(id.toLowerCase()),
      ),
    ),
    connections: oneOf(sql`c.connection_id`, filter.connectionIds),
    kinds: oneOf(sql`c.kind`, filter.kinds),
    slow: filter.slow ? slow : undefined,
  };
};

const inPlaceOf = ({ sessionId, conversationId }: ModelCallFilter) =>
  and(
    sessionId === undefined
      ? undefined
      : sql`c.session_id = ${sessionId}::uuid`,
    conversationId === undefined
      ? undefined
      : sql`c.conversation_id = ${conversationId}::uuid`,
  );

/** The calls `c` the filters keep, but for a text looked for. */
const keptByOthers = (reader: ModelCallReader, filter: ModelCallFilter): SQL =>
  and(inPlaceOf(filter), ...Object.values(filters(reader, filter))) ??
  sql`true`;

/** The calls `c` the filters keep. */
export const keptBy = (
  db: Database,
  reader: ModelCallReader,
  filter: ModelCallFilter,
): SQL => {
  const wanted = wantedOf(filter);
  return wanted === undefined
    ? keptByOthers(reader, filter)
    : sql`${keptByOthers(reader, filter)} AND ${named(db, reader, wanted)}`;
};

// To ten milliseconds, so that a period's calls share few enough waits to be
// counted by them: sorting each call's own takes longer than all the rest.
const waitOf = ({ daily }: ModelCallPeriod) =>
  daily ? CALL_DAY_WAIT : sql`(c.first_header_ms + 5) / 10 * 10`;

/** Of `waits` (`by`, `ms`, `calls`): the calls up to each wait, and all. */
const ranked = (waits: SQL): SQL =>
  sql`SELECT by, ms, sum(calls) OVER (PARTITION BY by ORDER BY ms) AS upto,
      sum(calls) OVER (PARTITION BY by) AS total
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
 * wait for the first response in `count` equal buckets, and what each filter
 * would keep. A daily one is read from its days added up when each bucket is of
 * whole days. `onUnlike` is told when those were not to be trusted, and the
 * calls were read instead.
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
  // Not width_bucket: it puts the first moment of some buckets in the one
  // before, by how it rounds.
  const bucket = sql`(floor((date_part('epoch', c.ended_at)
    - ${since / 1_000}::float8) / ${width / 1_000}::float8)::integer + 1)`;
  const bucketOfDay = sql`((c.day - ${period.since.toISOString()}::date)
    / ${Math.max(1, Math.floor(width / DAY_MS))}::integer + 1)`;
  const ofWholeDays = width % DAY_MS === 0;
  const kept = filters(reader, filter, sql`c.slow`);
  const all = and(...Object.values(kept)) ?? sql`true`;
  const besides = (own: keyof typeof kept) =>
    and(...Object.values({ ...kept, [own]: undefined })) ?? sql`true`;
  const choices = (
    part: "models" | "agents" | "connections" | "kinds",
    key: SQL,
  ) => sql`
    SELECT ${part}, NULL::integer, c.ended_as, c.http_status, ${key},
      sum(c.calls) FILTER (WHERE ${besides(part)}), NULL::integer, NULL::integer
    FROM whole c GROUP BY ${key}, c.ended_as, c.http_status`;
  // The calls are read twice on purpose: as two grouping sets of one reading,
  // the planner sorts a month of them on disk, which takes longer than the
  // second read.
  const fromCalls = ({ from, where }: Calls) => sql`cube AS MATERIALIZED (
      SELECT ${bucket} AS bucket, c.ended_as,
        CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
        c.model, c.agent_id, c.connection_id, c.kind, ${CALL_SLOW} AS slow,
        true AS kept, count(*) AS calls,
        sum(c.input_tokens) AS input, sum(c.output_tokens) AS output,
        sum(c.cache_creation_input_tokens) AS created,
        sum(c.cache_read_input_tokens) AS read
      FROM ${from} WHERE ${where} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    ), waits AS MATERIALIZED (
      SELECT ${bucket} AS by, ${waitOf(period)} AS ms, count(*) AS calls
      FROM ${from}
      WHERE ${where} AND ${and(...Object.values(filters(reader, filter))) ?? sql`true`}
        AND c.first_header_ms IS NOT NULL GROUP BY 1, 2
    )`;
  // Of what nothing is left once the hidden calls are taken away, not even
  // the name is; a count below zero is kept, to be found out.
  const fromDays = ({ apart, kept, sums, waits }: AddedDays) => {
    const waited = { period, by: bucketOfDay, where: and(all, kept) ?? all };
    return sql`
    apart AS MATERIALIZED (${apart("sums", waited)}), cube AS MATERIALIZED (
      SELECT ${bucketOfDay} AS bucket, c.ended_as, c.http_status, c.model,
        c.agent_id, c.connection_id, c.kind, c.slow, ${kept ?? sql`true`} AS kept,
        c.day, sum(c.calls) AS calls,
        sum(c.input_tokens) AS input, sum(c.output_tokens) AS output,
        sum(c.cache_creation_input_tokens) AS created,
        sum(c.cache_read_input_tokens) AS read,
        COALESCE(sum(c.calls) FILTER (WHERE c.added), 0) AS added,
        COALESCE(sum(c.calls) FILTER (WHERE c.added IS NOT FALSE), 0) AS of_days
      FROM (${sums}) c GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10
      HAVING sum(c.calls) <> 0 OR sum(c.calls) FILTER (WHERE c.added) < 0
    ), waits AS MATERIALIZED (${waits(waited)})`;
  };
  const figures = async (
    tx: Database,
    { calls, days }: { calls: Calls; days?: AddedDays },
  ) => {
    const rows = await planned<SummaryRow>(
      tx,
      // The cube is added up twice more first: what is told is of either.
      sql`WITH ${days ? fromDays(days) : fromCalls(calls)}, bucketed AS MATERIALIZED (
      SELECT c.bucket, c.ended_as, c.http_status, sum(c.calls) AS calls,
        sum(c.input) AS input, sum(c.output) AS output,
        sum(c.created) AS created, sum(c.read) AS read
      FROM cube c WHERE c.kept AND ${all} GROUP BY 1, 2, 3
    ), whole AS MATERIALIZED (
      SELECT c.ended_as, c.http_status, c.model, c.agent_id, c.connection_id,
        c.kind, c.slow, sum(c.calls) AS calls
      FROM cube c WHERE c.kept GROUP BY 1, 2, 3, 4, 5, 6, 7
    )
    SELECT 'bucket' AS part, bucket, ended_as, http_status, NULL::text AS key,
      calls, NULL::integer AS p50, NULL::integer AS p95
    FROM bucketed
    UNION ALL
    SELECT 'tokens', c.bucket, NULL, NULL, used.kind, sum(used.tokens), NULL, NULL
    FROM bucketed c CROSS JOIN LATERAL (VALUES ('input', c.input),
      ('output', c.output), ('cacheCreation', c.created), ('cacheRead', c.read)
    ) used(kind, tokens)
    GROUP BY c.bucket, used.kind
    UNION ALL
    SELECT 'ends', NULL, c.ended_as, c.http_status, NULL, sum(c.calls), NULL, NULL
    FROM whole c WHERE ${besides("ends")} GROUP BY c.ended_as, c.http_status
    UNION ALL
    SELECT 'slow', NULL, NULL, NULL, NULL, sum(c.calls), NULL, NULL
    FROM whole c WHERE ${besides("slow")} AND c.slow
    UNION ALL
    SELECT 'all', NULL, NULL, NULL, NULL, sum(c.calls), NULL, NULL FROM whole c
    UNION ALL ${choices("models", sql`c.model`)}
    UNION ALL ${choices("agents", sql`c.agent_id::text`)}
    UNION ALL ${choices("connections", sql`c.connection_id`)}
    UNION ALL ${choices("kinds", sql`c.kind`)}
    UNION ALL
    SELECT 'wait', by, NULL, NULL, NULL, max(total),
      min(ms) FILTER (WHERE upto >= total * 0.5),
      min(ms) FILTER (WHERE upto >= total * 0.95)
    FROM (${ranked(sql`(SELECT by, ms, sum(calls) AS calls FROM waits
        GROUP BY GROUPING SETS ((by, ms), (ms))) every`)}) waited
    GROUP BY by
    ${
      days &&
      sql`UNION ALL SELECT 'unlike', NULL, NULL, NULL, NULL,
        (SELECT count(*) FROM cube WHERE added < 0)
        + (SELECT count(*) FROM waits WHERE added < 0)
        + ${days.unlike(sql`SELECT day, of_days FROM cube`)}, NULL, NULL`
    }
    ORDER BY part, bucket, key, ended_as, http_status`,
      true,
      days !== undefined,
    );
    const unlike = rows.find((row) => row.part === "unlike");
    return { rows, unlike: Number(unlike?.calls ?? 0) };
  };
  const rows = await readPeriod(
    db,
    reader,
    { ...period, daily: period.daily === true && ofWholeDays },
    figures,
    { wanted: wantedOf(filter), inPlace: inPlaceOf(filter), onUnlike },
  );
  const of = (part: (typeof rows)[number]["part"]) =>
    rows.filter((row) => row.part === part);
  const endCount = (row: (typeof rows)[number]): ModelCallEndCount => ({
    endedAs: row.ended_as,
    httpStatus: row.http_status,
    calls: Number(row.calls),
  });
  const callsOf = (part: "all" | "slow") => Number(of(part)[0]?.calls ?? 0);
  const choicesOf = <Key extends string | null>(
    part: "models" | "agents" | "connections" | "kinds",
  ): ModelCallChoice<Key>[] => {
    const ends = new Map<Key, ModelCallEndCount[]>();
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
  const tokens = (nth: number, kind: keyof ModelCallTokens) =>
    used.get(`${nth} ${kind}`) ?? 0;
  const waits = new Map(of("wait").map((row) => [row.bucket, row]));
  const latency = (nth: number | null): ModelCallLatency => ({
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
  const [row] = await readPeriod(
    db,
    reader,
    { ...period, daily: false },
    async (tx, { calls: { from, where } }) => ({
      rows: await planned<{ ms: number | null }>(
        tx,
        sql`SELECT min(ms) FILTER (WHERE upto >= total * 0.5) AS ms FROM (${ranked(
          sql`(SELECT 1 AS by, (c.duration_ms + 50) / 100 * 100 AS ms, count(*) AS calls
            FROM ${from} WHERE ${where} AND ${keptByOthers(reader, filter)}
              AND c.duration_ms IS NOT NULL GROUP BY 2) took`,
        )}) waited`,
      ),
      unlike: 0,
    }),
    { wanted: wantedOf(filter), inPlace: inPlaceOf(filter) },
  );
  return row?.ms ?? null;
}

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
    const hours =
      days?.hours ??
      sql`SELECT ${CALL_HOUR}, c.connection_id, c.model, c.ended_as, 1, NULL::boolean
        FROM ${from} WHERE ${where}`;
    // A part of the period that is not of whole days is read from its calls.
    const waited = picked.daily
      ? { period: picked, by: sql`c.connection_id`, where: sql`true` }
      : undefined;
    const pickedDays = waited && days;
    const apart =
      days && sql`apart AS MATERIALIZED (${days.apart("hours", waited)}), `;
    const byWait = pickedDays
      ? undefined
      : sql`by_wait AS MATERIALIZED (
      SELECT c.connection_id, c.model, c.ended_as, ${waitOf(picked)} AS ms,
        count(*) AS calls, NULL::boolean AS added
      FROM ${from} WHERE ${where} AND ${inPeriod(picked)} GROUP BY 1, 2, 3, 4
    ), `;
    const left = sql`sum(calls) AS calls,
      COALESCE(sum(calls) FILTER (WHERE added), 0) AS added,
      COALESCE(sum(calls) FILTER (WHERE added IS NOT FALSE), 0) AS of_days`;
    const any = sql`HAVING sum(calls) <> 0 OR sum(calls) FILTER (WHERE added) < 0`;
    const rows = await planned<HealthRow>(
      tx,
      // The hours after a failure's own are added up whole; the calls of the
      // hour it was in are read again, for its time and those after it.
      sql`WITH ${apart}${byWait}ends AS MATERIALIZED (
      SELECT hour, connection_id, model, ended_as, ${left}
      FROM (${hours}) every(hour, connection_id, model, ended_as, calls, added)
      GROUP BY 1, 2, 3, 4 ${any}
    ), waits AS MATERIALIZED (${
      pickedDays
        ? pickedDays.waits(waited)
        : sql`SELECT connection_id AS by, ms, sum(calls) AS calls, 0 AS added
          FROM by_wait WHERE ms IS NOT NULL GROUP BY 1, 2`
    }), hours AS MATERIALIZED (
      SELECT c.connection_id, c.model, c.hour, ${failures},
        ${sumOf(sql`c.ended_as = 'succeeded'`)} AS succeeded
      FROM ends c WHERE c.connection_id IS NOT NULL GROUP BY 1, 2, 3
    ), picked AS (
      SELECT c.connection_id, c.model, sum(c.calls) AS every, ${failures}
      FROM ${
        pickedDays
          ? sql`ends c WHERE c.hour >= ${picked.since.toISOString()}::timestamptz
              AND c.hour < ${picked.until.toISOString()}::timestamptz`
          : sql`by_wait c`
      } GROUP BY 1, 2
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
      sum(m.failed), sum(m.every), 0, (SELECT min(ms)
        FROM (${ranked(sql`waits`)}) waited
        WHERE waited.by = m.connection_id AND upto >= total * 0.5)
    FROM models m GROUP BY m.connection_id
    ${
      days &&
      sql`UNION ALL SELECT 'unlike', NULL, NULL, NULL,
        (SELECT count(*) FROM ends WHERE added < 0)
        + (SELECT count(*) FROM waits WHERE added < 0)
        + ${days.unlike(sql`SELECT (hour AT TIME ZONE 'UTC')::date, of_days FROM ends`)}, 0, 0, 0, 0, NULL`
    }
    ORDER BY part, connection_id, model, at`,
      true,
      days !== undefined,
    );
    const unlike = rows.find((row) => row.part === "unlike");
    return { rows, unlike: Number(unlike?.calls ?? 0) };
  };
  const rows = await readPeriod(db, reader, period, figures, { onUnlike });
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
): Promise<ModelCallUsual> {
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

/** A ModelCallRow of a call `c`. */
export const COLUMNS = sql`c.exchange_id AS "exchangeId", c.kind,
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

/** By which column of a row each sort goes on from it. */
export const SORTED = {
  most_tokens: { by: ALL_TOKENS, of: "tokens", type: sql`integer` },
  recent: { by: sql`c.ended_at`, of: "endedAt", type: sql`timestamptz` },
  longest: { by: sql`c.duration_ms`, of: "durationMs", type: sql`integer` },
  slowest_first_response: {
    by: sql`c.first_header_ms`,
    of: "firstHeaderMs",
    type: sql`integer`,
  },
} as const;

/** A row a page goes on from: its number and what the page is sorted by. */
export type ModelCallAfter = Pick<ModelCallRow, "exchangeId"> &
  Partial<ModelCallRow>;

/**
 * One page of the calls the viewer may see, after the row `after` of the page
 * before it. A sort leaves out the calls that have nothing to be placed by.
 */
export async function modelCallPage(
  db: Database,
  reader: ModelCallReader,
  period: ModelCallPeriod,
  filter: ModelCallFilter,
  page: { sort: ModelCallSort; after?: ModelCallAfter; limit: number },
): Promise<ModelCallRow[]> {
  const { by, of, type } = SORTED[page.sort];
  const last = page.after;
  const from = sql`${last?.[of] ?? null}::${type}`;
  const reach = await inReach(db, reader);
  const readOf = (kept: SQL) => sql`${reach} AND ${inPeriod(period)}
    AND ${kept} AND ${by} IS NOT NULL AND ${
      last === undefined
        ? sql`true`
        : sql`${by} <= ${from} AND (${by}, c.exchange_id) < (${from}, ${last.exchangeId})`
    }`;
  const read = readOf(keptBy(db, reader, filter));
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
  const inDays = reader.agentIds === null && inPlaceOf(filter) === undefined;
  if (page.sort === "recent" && !(inDays && filter.text !== undefined)) {
    // Most pages fill from the newest calls, without a look at the period.
    // With a text no name has, that would be a look at every call of it.
    const rows = await pageOf(
      sql`(SELECT * FROM ${modelCalls} c WHERE ${read} ${first(NEWEST)}) c`,
      false,
    );
    if (rows.length === page.limit) return rows;
  }
  if (inDays) {
    // For one who sees little, a look at each call of the period is long.
    const rows = await oneMoment(db, async (tx) => {
      const seen = await seenInDays(tx, reader, period, wantedOf(filter));
      return (
        seen &&
        planned<ModelCallRow>(
          tx,
          sql`SELECT ${COLUMNS} FROM ${seen.from}
            WHERE ${seen.where} AND ${readOf(keptByOthers(reader, filter))}
            ${first(page.limit)}`,
        )
      );
    });
    if (rows !== null) return rows;
  }
  return pageOf(sql`${modelCalls} c`, true);
}

function numbered(of: Exclude<ModelCallNumber, { agentId: string }>): SQL {
  if ("exchangeId" in of) return sql`c.exchange_id = ${of.exchangeId}`;
  if ("exchangeIdStart" in of) {
    // Whole ids at both ends: their order is one in every collation.
    const start = of.exchangeIdStart;
    return sql`c.exchange_id BETWEEN ${`${start}-0000-0000-0000-000000000000`}
      AND ${`${start}-ffff-ffff-ffff-ffffffffffff`}
      AND left(c.exchange_id, 9) = ${`${start}-`}`;
  }
  if ("providerRequestId" in of) {
    return sql`c.provider_request_id = ${of.providerRequestId}`;
  }
  if ("sessionId" in of) return sql`c.session_id = ${of.sessionId}::uuid`;
  if ("conversationTurnId" in of) {
    return sql`c.exchange_id IN (SELECT exchange_id FROM ${conversationCalls}
      WHERE conversation_turn_id = ${of.conversationTurnId}::uuid)`;
  }
  // Through its session, whose index an attempt has none of its own beside.
  if ("attemptId" in of) {
    return sql`c.session_id = (SELECT session_id FROM ${attempts}
      WHERE id = ${of.attemptId}) AND c.attempt_id = ${of.attemptId}`;
  }
  const session = sql`(SELECT session_id FROM ${executions} WHERE id = ${of.executionId})`;
  return sql`c.session_id = ${session} AND c.attempt_id IN (SELECT id FROM ${attempts}
    WHERE session_id = ${session} AND execution_id = ${of.executionId})`;
}

/**
 * The calls a number names, of any time, newest first, after the row `after`;
 * none the viewer may not see.
 */
export async function modelCallsNumbered(
  db: Database,
  reader: ModelCallReader,
  of: ModelCallNumber,
  limit: number,
  after?: ModelCallAfter,
): Promise<ModelCallRow[]> {
  if ("agentId" in of) {
    const always = { since: new Date(0), until: new Date(8.64e13) };
    const filter = { agentIds: [of.agentId] };
    return modelCallPage(db, reader, always, filter, {
      sort: "recent",
      limit,
      ...(after && { after }),
    });
  }
  const read = await seenOnly(
    db,
    reader,
    sql`${await inReach(db, reader)} AND ${numbered(of)} AND ${
      after === undefined
        ? sql`true`
        : sql`(c.ended_at, c.exchange_id) < (${after.endedAt}::timestamptz, ${after.exchangeId})`
    }`,
    { shared: false },
  );
  return planned<ModelCallRow>(
    db,
    sql`SELECT ${COLUMNS} FROM ${modelCalls} c WHERE ${read}
      ORDER BY c.ended_at DESC, c.exchange_id DESC LIMIT ${limit}`,
    false,
  );
}
