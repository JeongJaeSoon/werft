/**
 * TEMPORARY, not for main: times an admin's month counted from days added up
 * beforehand, less what the reader may not see, on the seed of
 * model-call-bench.ts. A day is added up once it is over; the last one is
 * read call by call.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  conversationVisibleTo,
  sessionVisibleTo,
} from "../../packages/db/src/access-control/index.ts";
import type { Database } from "../../packages/db/src/queries.ts";
import * as schema from "../../packages/db/src/schema.ts";
import { sessions } from "../../packages/db/src/schema.ts";
import { sessionCleanedUp } from "../../packages/db/src/sessions/index.ts";
import { seedModelCalls } from "./model-call-seed.ts";

const adminUrl = process.env.BENCH_ADMIN_URL ?? "";
const out = Bun.argv[2] ?? "bench-out";
const DAYS = Number(Bun.argv[3] ?? 90);
const report: string[] = [];
const say = (line: string) => {
  report.push(line);
  console.error("[shapes]", line);
};

const base = await createTempDatabase({
  adminUrl,
  prefix: "shapes",
  migrate: true,
});
const pool = new Pool({
  connectionString: base.url,
  max: 1,
  options: "-c session_replication_role=replica -c synchronous_commit=off",
});
const plans: string[] = [];
try {
  const run = (text: string, params?: unknown[]) => pool.query(text, params);
  await run("SET maintenance_work_mem = '1GB'");
  const names = [
    "model_calls_workspace_idx",
    "model_calls_session_idx",
    "model_calls_conversation_idx",
    "model_calls_provider_request_idx",
  ];
  const { rows: indexes } = await run(
    "SELECT indexdef FROM pg_indexes WHERE indexname = ANY($1)",
    [names],
  );
  for (const name of names) await run(`DROP INDEX ${name}`);
  await run("SET work_mem = '256MB'");
  const seeded = await seedModelCalls(run, {
    people: 1_000,
    calls: 50,
    days: DAYS,
  });
  await run("RESET work_mem");
  for (const row of indexes) await run(String(row.indexdef));

  await run(`CREATE TABLE model_call_places (
    workspace_id uuid NOT NULL, day date NOT NULL, session_id uuid, conversation_id uuid)`);
  await run(`CREATE TABLE model_call_days (
    workspace_id uuid NOT NULL, day date NOT NULL, agent_id uuid, connection_id text,
    model text NOT NULL, kind text NOT NULL, ended_as text NOT NULL, http_status integer,
    slow boolean NOT NULL, wait integer, calls integer NOT NULL,
    input bigint, output bigint, created bigint, read bigint)`);
  await run(`CREATE TABLE model_call_hours (
    workspace_id uuid NOT NULL, hour timestamptz NOT NULL, connection_id text NOT NULL,
    model text NOT NULL, ended_as text NOT NULL, calls integer NOT NULL)`);
  const PLACED =
    "workspace_id IS NOT NULL AND (session_id IS NOT NULL OR conversation_id IS NOT NULL)";
  // To the tenth of a second shown.
  const WAIT = "(c.first_header_ms + 50) / 100 * 100";
  const DAY = "(c.ended_at AT TIME ZONE 'UTC')::date";
  const CUBE = `CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
    COALESCE(c.duration_ms >= 10000, false) AS slow, ${WAIT} AS wait`;
  const SUMS = `sum(c.input_tokens) AS input, sum(c.output_tokens) AS output,
    sum(c.cache_creation_input_tokens) AS created, sum(c.cache_read_input_tokens) AS read`;
  const today = `date_trunc('day', now(), 'UTC')`;
  const folded = performance.now();
  await run(`INSERT INTO model_call_places SELECT DISTINCT workspace_id, ${DAY}, session_id, conversation_id
    FROM model_calls c WHERE ${PLACED} AND ended_at < ${today} ORDER BY 1, 2`);
  await run(`INSERT INTO model_call_days
    SELECT workspace_id, ${DAY}, agent_id, connection_id, model, kind, ended_as, ${CUBE}, count(*), ${SUMS}
    FROM model_calls c WHERE ${PLACED} AND ended_at < ${today} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 ORDER BY 1, 2`);
  await run(`INSERT INTO model_call_hours
    SELECT workspace_id, date_trunc('hour', ended_at, 'UTC'), connection_id, model, ended_as, count(*)
    FROM model_calls c WHERE ${PLACED} AND connection_id IS NOT NULL AND ended_at < ${today}
    GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2`);
  say(`모으기, ${DAYS}일치 모두: ${Math.round(performance.now() - folded)} ms`);
  await run(`CREATE TABLE model_call_day_sums AS
    SELECT workspace_id, day, agent_id, connection_id, model, kind, ended_as, http_status, slow,
      sum(calls) AS calls, sum(input) AS input, sum(output) AS output, sum(created) AS created, sum(read) AS read
    FROM model_call_days GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 1, 2`);
  await run(`CREATE TABLE model_call_day_waits AS
    SELECT workspace_id, day, agent_id, connection_id, model, kind, ended_as, http_status, slow, wait, calls
    FROM model_call_days WHERE wait IS NOT NULL ORDER BY 1, 2`);
  await run("CREATE INDEX ON model_call_day_sums (workspace_id, day)");
  await run("CREATE INDEX ON model_call_day_waits (workspace_id, day)");
  await run("CREATE INDEX ON model_call_places (workspace_id, day)");
  await run("CREATE INDEX ON model_call_days (workspace_id, day)");
  await run("CREATE INDEX ON model_call_hours (workspace_id, hour)");
  await run("VACUUM ANALYZE");
  say("| 표 | 줄 | 크기 |");
  say("|---|---:|---:|");
  for (const table of [
    "model_calls",
    "model_call_places",
    "model_call_days",
    "model_call_day_sums",
    "model_call_day_waits",
    "model_call_hours",
  ]) {
    const { rows } = await run(
      `SELECT count(*)::text AS n, pg_size_pretty(pg_total_relation_size('${table}')) AS size FROM ${table}`,
    );
    say(`| ${table} | ${rows[0]?.n} | ${rows[0]?.size} |`);
  }

  const db = drizzle(pool, { schema }) as unknown as Database;
  const reader = seeded.readers["어드민"];
  if (reader === undefined) throw new Error("no admin");
  const { workspaceId, viewer } = reader;
  const from = sql.raw(`(${today} - interval '29 days')`);
  const day0 = sql.raw(`(${today} - interval '29 days')::date`);
  const now = sql.raw(today);
  const until = sql`${seeded.until.toISOString()}::timestamptz`;
  const steps: Record<string, number[]> = {};
  const time = async <T>(name: string, work: () => Promise<T>) => {
    const began = performance.now();
    const result = await work();
    steps[name] ??= [];
    steps[name].push(performance.now() - began);
    return result;
  };
  const rowsOf = async <T>(name: string, statement: SQL, explain: boolean) => {
    if (explain) {
      const { rows } = (await db.execute<{ "QUERY PLAN": string }>(
        sql`EXPLAIN (ANALYZE, BUFFERS) ${statement}`,
      )) as unknown as { rows: { "QUERY PLAN": string }[] };
      plans.push(
        `### ${name}`,
        ...rows.map((row) => row["QUERY PLAN"].slice(0, 250)),
        "",
      );
    }
    return time(
      name,
      async () =>
        ((await db.execute(statement)) as unknown as { rows: T[] }).rows,
    );
  };
  const ids = (list: string[]) => sql`${sql.param(list)}::uuid[]`;

  /** What one read does, whole: the places, who sees them, the figures. */
  async function month(explain: boolean, once: boolean) {
    for (const setting of [
      "jit = off",
      "work_mem = '32MB'",
      "parallel_setup_cost = 0",
      "parallel_tuple_cost = 0",
    ])
      await db.execute(sql.raw(`SET ${setting}`));
    const places = await rowsOf<{
      session: string | null;
      talk: string | null;
    }>(
      "자리 찾기",
      sql`SELECT session_id AS session, conversation_id AS talk FROM model_call_places
          WHERE workspace_id = ${workspaceId} AND day >= ${day0}
        UNION SELECT c.session_id, c.conversation_id FROM model_calls c
          WHERE c.workspace_id = ${workspaceId} AND c.ended_at >= ${now} AND c.ended_at < ${until}
            AND COALESCE(c.session_id, c.conversation_id) IS NOT NULL`,
      explain,
    );
    const asked = places.flatMap((of) => of.session ?? []);
    const talks = places.flatMap((of) => of.talk ?? []);
    const seen = new Set(
      (
        await rowsOf<{ place: string }>(
          "볼 권한",
          sql`SELECT ${sessions.id} AS place FROM ${sessions}
            WHERE ${sessions.id} = ANY(${ids(asked)})
              AND ${sessionVisibleTo(db, viewer)} AND NOT ${sessionCleanedUp(sessions.id)}
            UNION ALL
            SELECT place FROM unnest(${ids(talks)}) place
            WHERE ${conversationVisibleTo(viewer, sql`place`)}`,
          explain,
        )
      ).map((row) => row.place),
    );
    const hiddenSessions = asked.filter((id) => !seen.has(id));
    const hiddenTalks = talks.filter((id) => !seen.has(id));
    /** The calls to take away, and those of the day not yet added up. */
    const signed = (columns: SQL, group: SQL) => {
      const hidden = (place: SQL, list: string[]) => sql`
        SELECT ${columns}, -count(*)::integer AS calls, -sum(c.input_tokens) AS input,
          -sum(c.output_tokens) AS output, -sum(c.cache_creation_input_tokens) AS created,
          -sum(c.cache_read_input_tokens) AS read
        FROM model_calls c WHERE ${place} = ANY(${ids(list)})
          AND c.workspace_id = ${workspaceId} AND c.ended_at >= ${from} AND c.ended_at < ${now}
        GROUP BY ${group}`;
      const less = once
        ? hidden(sql`COALESCE(c.session_id, c.conversation_id)`, [
            ...hiddenSessions,
            ...hiddenTalks,
          ])
        : sql`${hidden(sql`c.session_id`, hiddenSessions)}
          UNION ALL ${hidden(sql`c.conversation_id`, hiddenTalks)}`;
      return sql`${less}
        UNION ALL SELECT ${columns}, count(*)::integer, sum(c.input_tokens), sum(c.output_tokens),
          sum(c.cache_creation_input_tokens), sum(c.cache_read_input_tokens)
        FROM model_calls c WHERE c.workspace_id = ${workspaceId}
          AND c.ended_at >= ${now} AND c.ended_at < ${until}
          AND COALESCE(c.session_id, c.conversation_id) = ANY(${ids([...seen])})
        GROUP BY ${group}`;
    };
    const live = signed(
      sql.raw(
        `${DAY} AS day, agent_id, connection_id, model, kind, ended_as, ${CUBE}`,
      ),
      sql`1, 2, 3, 4, 5, 6, 7, 8, 9`,
    );
    const inMonth = sql`workspace_id = ${workspaceId} AND day >= ${day0}`;
    const figures = await rowsOf<{ calls: string }>(
      "합계, 그래프, 거르기의 수",
      sql`WITH ${
        once
          ? sql`live AS MATERIALIZED (${live}), calls AS MATERIALIZED (
          SELECT day, agent_id, connection_id, model, kind, ended_as, http_status, slow,
            calls, input, output, created, read
          FROM model_call_day_sums WHERE ${inMonth}
          UNION ALL SELECT day, agent_id, connection_id, model, kind, ended_as, http_status, slow,
            sum(calls), sum(input), sum(output), sum(created), sum(read)
          FROM live GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
        ), waited AS (
          SELECT day, wait, calls FROM model_call_day_waits WHERE ${inMonth}
          UNION ALL SELECT day, wait, calls FROM live
        )`
          : sql`calls AS MATERIALIZED (
          SELECT day, agent_id, connection_id, model, kind, ended_as, http_status, slow, wait,
            calls, input, output, created, read
          FROM model_call_days WHERE ${inMonth}
          UNION ALL ${live}
        ), waited AS (SELECT day, wait, calls FROM calls)`
      }, buckets AS (
          SELECT day, ended_as, http_status, sum(calls) AS calls, sum(input) AS input,
            sum(output) AS output, sum(created) AS created, sum(read) AS read
          FROM calls GROUP BY 1, 2, 3
        ), cube AS MATERIALIZED (
          SELECT agent_id, connection_id, model, kind, ended_as, http_status, slow, sum(calls) AS calls
          FROM calls GROUP BY 1, 2, 3, 4, 5, 6, 7
        ), waits AS MATERIALIZED (
          SELECT day, wait, sum(calls) AS calls FROM waited WHERE wait IS NOT NULL GROUP BY 1, 2
        )
        SELECT 'bucket' AS part, day::text AS key, ended_as, calls, input FROM buckets
        UNION ALL SELECT 'model', model, ended_as, sum(calls), 0 FROM cube GROUP BY 2, 3
        UNION ALL SELECT 'agent', agent_id::text, ended_as, sum(calls), 0 FROM cube GROUP BY 2, 3
        UNION ALL SELECT 'connection', connection_id, ended_as, sum(calls), 0 FROM cube GROUP BY 2, 3
        UNION ALL SELECT 'kind', kind, ended_as, sum(calls), 0 FROM cube GROUP BY 2, 3
        UNION ALL SELECT 'all', NULL, NULL, sum(calls), 0 FROM cube
        UNION ALL SELECT 'p50', day::text, NULL, min(wait) FILTER (WHERE upto >= total * 0.5),
          min(wait) FILTER (WHERE upto >= total * 0.95)
        FROM (SELECT day, wait, sum(calls) OVER (PARTITION BY day ORDER BY wait) AS upto,
          sum(calls) OVER (PARTITION BY day) AS total FROM waits) w GROUP BY day`,
      explain,
    );
    const health = await rowsOf<{ calls: string }>(
      "연결 상태, 붐빈 시간",
      sql`WITH hours AS MATERIALIZED (
          SELECT connection_id, model, hour, ended_as, sum(calls) AS calls FROM (
            SELECT connection_id, model, hour, ended_as, calls
            FROM model_call_hours WHERE workspace_id = ${workspaceId} AND hour >= ${from}
            UNION ALL
            SELECT connection_id, model, hour, ended_as, calls FROM (${signed(
              sql`c.connection_id, c.model, date_trunc('hour', c.ended_at, 'UTC') AS hour, c.ended_as`,
              sql`1, 2, 3, 4`,
            )}) less
          ) every GROUP BY 1, 2, 3, 4
        )
        SELECT connection_id, model, sum(calls) AS calls,
          max(hour) FILTER (WHERE ended_as IN ('busy', 'error', 'unreached', 'broken') AND calls > 0) AS failed
        FROM hours GROUP BY 1, 2
        UNION ALL SELECT connection_id, model, sum(calls), hour FROM hours GROUP BY 1, 2, hour
        HAVING sum(calls) FILTER (WHERE ended_as = 'busy') >= 2
          AND sum(calls) FILTER (WHERE ended_as = 'busy') * 5 > sum(calls)`,
      explain,
    );
    return { hiddenSessions, hiddenTalks, seen, figures, health };
  }

  const timeAll = async (title: string, once: boolean) => {
    for (const name of Object.keys(steps)) delete steps[name];
    const first = await month(true, once);
    for (const name of Object.keys(steps)) delete steps[name];
    for (let nth = 0; nth < 7; nth += 1) await month(false, once);
    const middle = (name: string) =>
      [...(steps[name] ?? [])].sort((a, b) => a - b)[3] ?? 0;
    const shared = middle("자리 찾기") + middle("볼 권한");
    say(
      `| ${title} | ${Object.keys(steps)
        .map((name) => middle(name).toFixed(0))
        .join(
          " | ",
        )} | ${(shared + middle("합계, 그래프, 거르기의 수")).toFixed(0)} | ${(shared + middle("연결 상태, 붐빈 시간")).toFixed(0)} |`,
    );
    return first;
  };
  say("");
  say(
    "| 색인 | 자리 찾기 | 볼 권한 | 합계 셈 | 연결 셈 | 합계 모두 | 연결 상태 모두 |",
  );
  say("|---|---:|---:|---:|---:|---:|---:|");
  const first = await timeAll("지금 색인", false);
  const single = await timeAll("지금 색인, 가려진 것을 한 번에", true);
  say("");
  const sorted = (rows: unknown[]) =>
    JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());
  say(
    `두 모양의 답이 같음: ${sorted(first.figures) === sorted(single.figures) && sorted(first.health) === sorted(single.health)}`,
  );
  const { rows: exact } = await run(
    `SELECT count(*)::text AS n FROM model_calls c WHERE workspace_id = $1
       AND ended_at >= ${today} - interval '29 days' AND ended_at < GREATEST($2::timestamptz, ${today})
       AND COALESCE(session_id, conversation_id) = ANY($3)`,
    [workspaceId, seeded.until.toISOString(), [...first.seen]],
  );
  const all = first.figures.find(
    (row) => (row as unknown as { part: string }).part === "all",
  );
  say(
    `볼 수 있는 호출: 하나씩 세면 ${exact[0]?.n}, 빼서 세면 ${all?.calls}. 가려진 세션 ${first.hiddenSessions.length}, 대화 ${first.hiddenTalks.length}`,
  );
  say("");
  const cover =
    "INCLUDE (agent_id, connection_id, model, kind, ended_as, http_status, duration_ms, first_header_ms, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, workspace_id)";
  await run("DROP INDEX model_calls_session_idx");
  await run("DROP INDEX model_calls_conversation_idx");
  await run(
    `CREATE INDEX covering_session ON model_calls (session_id, ended_at) ${cover} WHERE session_id IS NOT NULL`,
  );
  await run(
    `CREATE INDEX covering_talk ON model_calls (conversation_id, ended_at) ${cover} WHERE conversation_id IS NOT NULL`,
  );
  await run("ANALYZE model_calls");
  const { rows: sizes } = await run(
    "SELECT indexrelname AS name, pg_size_pretty(pg_relation_size(indexrelid)) AS size FROM pg_stat_user_indexes WHERE relname = 'model_calls'",
  );
  await timeAll("세션과 대화 색인에 열을 더함", false);
  for (const row of sizes) say(`| 색인 ${row.name} | ${row.size} |`);
} finally {
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.md"), `${report.join("\n")}\n`);
  await writeFile(join(out, "plans.txt"), `${plans.join("\n")}\n`);
  await pool.end();
  await base.drop();
}
