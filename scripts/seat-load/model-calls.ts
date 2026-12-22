/**
 * What the model calls of an install cost and how long judgments wait, read
 * only from its database over the last `--hours`:
 *   - resumed_cache_read: on an attempt that resumes a session (one with an
 *     earlier attempt), cache_read_input_tokens of its first and second call.
 *   - judgment_calls: per judgment call class, duration, output tokens, and
 *     calls whose output reached max_tokens. stop_reason is stored nowhere;
 *     output tokens at max_tokens stand for a max_tokens stop.
 *   - message_to_judgment: seconds from the newest (and oldest) message a
 *     judgment read to its end, by how many channels were judged that hour.
 * A section with no rows says so instead of a number.
 *
 *   MODEL_CALLS_DB_URL=<url> bun run scripts/seat-load/model-calls.ts --out <file> [--hours 24]
 */
import { writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { NO_DATA } from "./worker-metrics.ts";

export { NO_DATA };

export type Query = (
  text: string,
  params: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>;

type Section =
  | { status: "no_data"; note: typeof NO_DATA }
  | { status: "ok"; rows: Record<string, unknown>[] };

const RESUMED_CACHE_READ = `
  WITH resumed AS (
    SELECT a.id FROM attempts a
    WHERE a.started_at > now() - make_interval(hours => $1)
      AND EXISTS (
        SELECT 1 FROM attempts p
        WHERE p.session_id = a.session_id AND p.started_at < a.started_at)
  ), calls AS (
    SELECT u.cache_read_input_tokens AS cache_read,
      row_number() OVER (PARTITION BY u.attempt_id ORDER BY u.recorded_at) AS call
    FROM provider_usage u JOIN resumed r ON r.id = u.attempt_id
  )
  SELECT call::int, count(*)::int AS calls,
    count(*) FILTER (WHERE cache_read > 0)::int AS with_cache_read,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY cache_read) AS cache_read_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY cache_read) AS cache_read_p95
  FROM calls WHERE call <= 2 GROUP BY call ORDER BY call`;

const JUDGMENT_CALLS = `
  WITH c AS (
    SELECT call_class,
      extract(epoch FROM ended_at - started_at) * 1000 AS duration_ms,
      (usage->>'outputTokens')::numeric AS output_tokens, max_tokens
    FROM conversation_calls
    WHERE call_class IN ('m1', 'summary') AND started_at IS NOT NULL
      AND ended_at IS NOT NULL
      AND started_at > now() - make_interval(hours => $1)
  )
  SELECT call_class, count(*)::int AS calls,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS duration_ms_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS duration_ms_p95,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY output_tokens) AS output_tokens_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY output_tokens) AS output_tokens_p95,
    count(*) FILTER (WHERE output_tokens >= max_tokens)::int AS at_max_tokens,
    count(*) FILTER (WHERE output_tokens IS NULL)::int AS without_usage
  FROM c GROUP BY call_class ORDER BY call_class`;

const MESSAGE_TO_JUDGMENT = `
  WITH j AS (
    SELECT slack_team_id || ':' || slack_channel_id AS channel,
      date_trunc('hour', judged_at) AS hour,
      extract(epoch FROM judged_at) - refs[cardinality(refs)]::numeric AS newest_s,
      extract(epoch FROM judged_at) - refs[1]::numeric AS oldest_s
    FROM conversation_judgments
    WHERE judged_at > now() - make_interval(hours => $1)
      AND cardinality(refs) > 0
      AND refs[1] ~ '^[0-9]+(\\.[0-9]+)?$'
      AND refs[cardinality(refs)] ~ '^[0-9]+(\\.[0-9]+)?$'
  ), hours AS (
    SELECT hour, count(DISTINCT channel)::int AS channels FROM j GROUP BY hour
  )
  SELECT CASE WHEN h.channels <= 100 THEN '1-100'
      WHEN h.channels <= 500 THEN '101-500'
      WHEN h.channels <= 2000 THEN '501-2000'
      ELSE 'over 2000' END AS channels_per_hour,
    count(*)::int AS judgments,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY newest_s) AS newest_s_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY newest_s) AS newest_s_p95,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY oldest_s) AS oldest_s_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY oldest_s) AS oldest_s_p95
  FROM j JOIN hours h USING (hour)
  GROUP BY 1 ORDER BY min(h.channels)`;

const section = async (
  query: Query,
  text: string,
  hours: number,
): Promise<Section> => {
  const { rows } = await query(text, [hours]);
  if (rows.length === 0) return { status: "no_data", note: NO_DATA };
  return {
    status: "ok",
    rows: rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === "number"
            ? Number(value.toFixed(2))
            : value === null || typeof value === "string"
              ? value
              : Number(value),
        ]),
      ),
    ),
  };
};

export async function modelCallReport(query: Query, hours: number) {
  return {
    hours,
    resumed_cache_read: await section(query, RESUMED_CACHE_READ, hours),
    judgment_calls: await section(query, JUDGMENT_CALLS, hours),
    message_to_judgment: await section(query, MESSAGE_TO_JUDGMENT, hours),
  };
}

if (import.meta.main) {
  const args = new Map<string, string>();
  for (let i = 2; i < Bun.argv.length; i += 2)
    args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
  const url = process.env.MODEL_CALLS_DB_URL;
  const outPath = args.get("--out");
  if (!url || !outPath)
    throw new Error(
      "usage: MODEL_CALLS_DB_URL=<url> model-calls.ts --out <file> [--hours 24]",
    );
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const report = await modelCallReport(
      (text, params) => pool.query(text, params),
      Number(args.get("--hours") ?? 24),
    );
    await writeFile(
      outPath,
      `${JSON.stringify({ generated_at: new Date().toISOString(), ...report }, null, 1)}\n`,
    );
  } finally {
    await pool.end();
  }
}
