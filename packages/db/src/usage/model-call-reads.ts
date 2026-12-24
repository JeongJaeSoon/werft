import {
  MODEL_CALL_END_VALUES,
  MODEL_CALL_REFUSED_STATUSES,
  type ModelCallEnd,
  type ModelCallKind,
  type ModelCallResult,
  type ModelCallStreamError,
  modelCallResultOf,
} from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import {
  conversationVisibleTo,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { hiddenExchanges } from "../conversations/index.ts";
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
  /**
   * Beside those agents' calls, the viewer's own of any agent: of a session
   * they started, or a conversation's made for them.
   */
  own?: boolean;
};

/** By when a call ended, from `since` up to `until`. */
export type ModelCallPeriod = { since: Date; until: Date };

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

const at = (date: Date) => sql`${date.toISOString()}::timestamptz`;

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

/** The calls the enclosing query reads as `c`, before who may see each. */
async function inReach(
  db: Database,
  { workspaceId, viewer, agentIds, own }: ModelCallReader,
): Promise<SQL> {
  const every = sql`c.workspace_id = ${workspaceId}::uuid`;
  if (agentIds === null) return every;
  const reached = [inArray(sql`c.agent_id`, [...agentIds])];
  if (own && viewer.userId !== null) {
    // Listed first: only then are they found by an index and not among a
    // period's calls.
    const started = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.createdByUserId, viewer.userId));
    reached.push(
      sql`c.requester_user_id = ${viewer.userId}::uuid`,
      sql`c.session_id = ANY(${listed(started.map(({ id }) => id))})`,
    );
  }
  return sql`${every} AND ${or(...reached)}`;
}

const inPeriod = ({ since, until }: ModelCallPeriod): SQL =>
  sql`c.ended_at >= ${at(since)} AND c.ended_at < ${at(until)}`;

const SLOW = sql`COALESCE(c.duration_ms >= 10000, false)`;

const filters = (filter: ModelCallFilter, slow = SLOW) => {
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

const inPlace = ({ sessionId, conversationId }: ModelCallFilter): SQL =>
  and(
    sessionId === undefined
      ? undefined
      : sql`c.session_id = ${sessionId}::uuid`,
    conversationId === undefined
      ? undefined
      : sql`c.conversation_id = ${conversationId}::uuid`,
  ) ?? sql`true`;

const listed = (ids: (string | null)[]): SQL =>
  sql`${sql.param(ids.filter((id) => id !== null))}::uuid[]`;

/**
 * The planner takes a month's calls for far more groups than they make. So it
 * would compile the plan, which takes longer than the read, spill the groups
 * to disk, and leave its workers idle. `shared`: unless a page is found with
 * no look at the period, where starting the workers takes longer.
 */
const planned = <T>(db: Database, statement: SQL, shared = true) =>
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
  { viewer, workspaceId }: ModelCallReader,
  read: SQL,
  { calls = sql`${modelCalls} c`, shared = true } = {},
): Promise<SQL> {
  const asked = await planned<{
    session: string | null;
    conversation: string | null;
  }>(
    db,
    sql`SELECT c.session_id AS session, c.conversation_id AS conversation
      FROM ${calls} WHERE ${read} GROUP BY 1, 2`,
    shared,
  );
  const places = await planned<{ place: string }>(
    db,
    sql`SELECT ${sessions.id} AS place FROM ${sessions}
      WHERE ${sessions.id} = ANY(${listed(asked.map((of) => of.session))})
        AND ${sessionVisibleTo(db, viewer)} AND NOT ${sessionCleanedUp(sessions.id)}
      UNION ALL
      SELECT place FROM unnest(${listed(asked.map((of) => of.conversation))}) place
      WHERE ${conversationVisibleTo(viewer, sql`place`)}`,
    shared,
  );
  // A conversation is hidden a thread at a time, so its calls are told apart.
  const hidden = rowsOf<{ exchange_id: string }>(
    await db.execute(hiddenExchanges(workspaceId)),
  ).map((row) => row.exchange_id);
  return sql`${read} AND COALESCE(c.session_id, c.conversation_id)
    = ANY(${listed(places.map(({ place }) => place))})
    AND c.exchange_id <> ALL(${sql.param(hidden)}::text[])`;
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
    sql`${await inReach(db, reader)} AND ${inPeriod(period)} AND ${inPlace(filter)}`,
  );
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
  const rows = await planned<{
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
    // Read twice on purpose: as two grouping sets of one reading, the planner
    // sorts a month's calls on disk, which takes longer than the second read.
    sql`WITH cube AS MATERIALIZED (
      SELECT ${bucket} AS bucket, c.ended_as,
        CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
        c.model, c.agent_id, c.connection_id, c.kind, ${SLOW} AS slow,
        count(*) AS calls,
        sum(c.input_tokens) AS input, sum(c.output_tokens) AS output,
        sum(c.cache_creation_input_tokens) AS created,
        sum(c.cache_read_input_tokens) AS read
      FROM ${modelCalls} c WHERE ${read} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    ), waits AS MATERIALIZED (
      SELECT ${bucket} AS bucket, ${WAIT} AS ms, count(*) AS calls
      FROM ${modelCalls} c
      WHERE ${read} AND ${and(...Object.values(filters(filter))) ?? sql`true`}
        AND c.first_header_ms IS NOT NULL GROUP BY 1, 2
    )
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
    GROUP BY bucket`,
  );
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
    sql`${await inReach(db, reader)} AND ${inPeriod(period)} AND ${inPlace(filter)}
      AND ${and(...Object.values(filters(filter))) ?? sql`true`}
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
    sql`${await inReach(db, reader)} AND ${inPeriod(period)} AND c.connection_id IS NOT NULL`,
  );
  const within = inPeriod(picked);
  const rows = await planned<{
    part: "hour" | "model" | "connection";
    connection_id: string;
    model: string;
    at: string | null;
    calls: string | number;
    busy: string | number;
    failed: string | number;
    every: string | number;
    since: string | number;
    p50: number | null;
  }>(
    db,
    // The hours after a failure's own are added up whole; the calls of the
    // hour it was in are read again, to count those after it.
    sql`WITH hours AS MATERIALIZED (
      SELECT c.connection_id, c.model,
        date_trunc('hour', c.ended_at, 'UTC') AS hour,
        count(*) FILTER (WHERE ${KNOWN}) AS calls,
        count(*) FILTER (WHERE c.ended_as = 'busy') AS busy,
        count(*) FILTER (WHERE ${FAILED}) AS failed,
        count(*) FILTER (WHERE c.ended_as = 'succeeded') AS succeeded,
        max(c.ended_at) FILTER (WHERE ${FAILED}) AS failed_at,
        count(*) FILTER (WHERE ${within}) AS picked_every,
        count(*) FILTER (WHERE ${within} AND ${KNOWN}) AS picked,
        count(*) FILTER (WHERE ${within} AND c.ended_as = 'busy') AS picked_busy,
        count(*) FILTER (WHERE ${within} AND ${FAILED}) AS picked_failed
      FROM ${modelCalls} c WHERE ${read} GROUP BY 1, 2, 3
    ), waits AS MATERIALIZED (
      SELECT c.connection_id, ${WAIT} AS ms, count(*) AS calls
      FROM ${modelCalls} c
      WHERE ${read} AND ${within} AND c.first_header_ms IS NOT NULL GROUP BY 1, 2
    ), models AS (
      SELECT connection_id, model, max(failed_at) AS at,
        sum(picked_every) AS every, sum(picked) AS calls, sum(picked_busy) AS busy, sum(picked_failed) AS failed
      FROM hours GROUP BY 1, 2
    )
    SELECT 'hour' AS part, connection_id, model, hour::text AS at, calls, busy,
      failed, 0 AS every, 0 AS since, NULL::integer AS p50
    FROM hours WHERE busy >= 2 AND busy * 5 > calls
    UNION ALL
    SELECT 'model', m.connection_id, m.model, m.at::text, m.calls, m.busy,
      m.failed, 0, (SELECT COALESCE(sum(h.succeeded), 0) FROM hours h
        WHERE h.connection_id = m.connection_id AND h.model = m.model AND h.hour > m.at)
      + (SELECT count(*) FROM ${modelCalls} c
        WHERE ${read} AND c.connection_id = m.connection_id AND c.model = m.model
          AND c.ended_as = 'succeeded' AND c.ended_at > m.at
          AND c.ended_at < date_trunc('hour', m.at, 'UTC') + interval '1 hour'),
      NULL
    FROM models m
    UNION ALL
    SELECT 'connection', m.connection_id, NULL, NULL, sum(m.calls), sum(m.busy),
      sum(m.failed), sum(m.every), 0, (SELECT min(ms) FROM (${ranked(
        sql`waits`,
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
  const read = sql`${await inReach(db, reader)} AND ${inPeriod(period)} AND ${inPlace(filter)}
    AND ${and(...Object.values(filters(filter))) ?? sql`true`}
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
        WHERE ${await seenOnly(db, reader, read, { calls, shared })}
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
