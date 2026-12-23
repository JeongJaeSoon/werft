/**
 * What the model call screen's reads and the write of a call's record cost on
 * a workspace with millions of calls, on one throwaway PostgreSQL. Two copies
 * of one seeded database are timed in turn: `bare` has the table with its
 * primary key alone, `indexed` the indexes of the schema. A third shape, an
 * hourly tally a session, is timed beside them for the counts it can answer.
 *
 *   BENCH_ADMIN_URL=<server url> bun run scripts/seat-load/model-call-bench.ts --out <folder> \
 *     [--people 1000] [--calls 50] [--days 90] [--runs 15]
 *
 * A workspace's day is `people` sessions, one a person, of `calls` calls each:
 * five turns of ten calls. That is a guess, on the high side for a company of
 * that size, not a figure read from an installation. Another workspace
 * holds a third as many. The databases it makes are dropped at the end.
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { recordModelCall } from "../../packages/db/src/limits/model-calls.ts";
import type { Database } from "../../packages/db/src/queries.ts";
import * as schema from "../../packages/db/src/schema.ts";
import {
  type ModelCallFilter,
  type ModelCallPeriod,
  type ModelCallReader,
  type ModelCallRow,
  modelCallHealth,
  modelCallPage,
  modelCallSummary,
  modelCallsNumbered,
  modelCallUsual,
} from "../../packages/db/src/usage/model-call-reads.ts";
import { type SeededCalls, seedModelCalls } from "./model-call-seed.ts";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2)
  args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
const adminUrl = process.env.BENCH_ADMIN_URL;
const out = args.get("--out");
if (!adminUrl || !out)
  throw new Error(
    "usage: BENCH_ADMIN_URL=<url> model-call-bench.ts --out <folder> ...",
  );
const scale = {
  people: Number(args.get("--people") ?? 1_000),
  calls: Number(args.get("--calls") ?? 50),
  days: Number(args.get("--days") ?? 90),
};
const RUNS = Number(args.get("--runs") ?? 15);
const log = (...parts: unknown[]) =>
  console.error("[model-call-bench]", ...parts);

const quantile = (values: number[], p: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return Number(
    (sorted[Math.ceil(p * sorted.length) - 1] ?? Number.NaN).toFixed(1),
  );
};
const spread = (values: number[]) =>
  `${quantile(values, 0.5)} | ${quantile(values, 0.95)}`;

const report: string[] = [];
const say = (...lines: string[]) => {
  report.push(...lines);
  for (const line of lines) log(line);
};

type Side = {
  name: "bare" | "indexed";
  pool: Pool;
  db: Database;
  /** The last statement sent, to explain it as it ran. */
  last: { text: string; params: unknown[] };
};

function sideOf(name: Side["name"], url: string, options = ""): Side {
  const pool = new Pool({ connectionString: url, max: 10, options });
  const last: Side["last"] = { text: "", params: [] };
  const db = drizzle(pool, {
    schema,
    logger: {
      logQuery(text, params) {
        if (/^\s*(WITH|SELECT)/i.test(text))
          Object.assign(last, { text, params });
      },
    },
  }) as unknown as Database;
  return { name, pool, db, last };
}

const timed = async (work: () => Promise<unknown>) => {
  const from = performance.now();
  await work();
  return performance.now() - from;
};

/** Each of `works` in turn, `runs` times, after one run of each not counted. */
async function inTurn(works: (() => Promise<unknown>)[], runs: number) {
  const times = works.map((): number[] => []);
  for (let run = -1; run < runs; run += 1) {
    for (const [index, work] of works.entries()) {
      const took = await timed(work);
      if (run >= 0) times[index]?.push(took);
    }
  }
  return times;
}

const plans: string[] = [];
async function explain(title: string, side: Side) {
  const client = await side.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL jit = off");
    const { rows } = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS) ${side.last.text}`,
      side.last.params,
    );
    await client.query("ROLLBACK");
    plans.push(
      `### ${title}`,
      ...rows.map((row) => String(row["QUERY PLAN"])),
      "",
    );
  } finally {
    client.release();
  }
}

/** The counts over the hourly tally, by the same places a reader may see. */
const TALLY = `
  CREATE TABLE model_call_hours AS
  SELECT workspace_id, date_trunc('hour', ended_at) AS hour,
    session_id, conversation_id, ended_as,
    CASE WHEN ended_as = 'error' THEN http_status END AS http_status,
    model, agent_id, connection_id, count(*)::integer AS calls
  FROM model_calls GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9`;

const base = await createTempDatabase({
  adminUrl,
  prefix: "callsbase",
  migrate: true,
});
const copies: { drop(): Promise<void> }[] = [base];
try {
  const seedPool = new Pool({
    connectionString: base.url,
    max: 1,
    options:
      "-c session_replication_role=replica -c synchronous_commit=off -c maintenance_work_mem=1GB -c work_mem=256MB",
  });
  let seeded: SeededCalls;
  const drops = [
    "model_calls_workspace_idx",
    "model_calls_session_idx",
    "model_calls_provider_request_idx",
  ];
  const indexes = (
    await seedPool.query(
      "SELECT indexdef FROM pg_indexes WHERE indexname = ANY($1) ORDER BY indexname",
      [drops],
    )
  ).rows.map((row) => String(row.indexdef));
  if (indexes.length !== drops.length) throw new Error("an index is not there");
  try {
    const seedSeconds = await (async () => {
      const from = performance.now();
      for (const name of drops) await seedPool.query(`DROP INDEX ${name}`);
      seeded = await seedModelCalls(
        (text, params) => seedPool.query(text, params),
        scale,
      );
      await seedPool.query("VACUUM ANALYZE");
      return Math.round((performance.now() - from) / 1_000);
    })();
    log(`seeded in ${seedSeconds} s`);
  } finally {
    await seedPool.end();
  }
  const bare = await createTempDatabase({
    adminUrl,
    prefix: "callsbare",
    template: base.name,
  });
  copies.push(bare);
  const indexed = await createTempDatabase({
    adminUrl,
    prefix: "callsidx",
    template: base.name,
  });
  copies.push(indexed);

  const build = new Pool({ connectionString: indexed.url, max: 1 });
  for (const definition of indexes) await build.query(definition);
  const tallySeconds = (await timed(() => build.query(TALLY))) / 1_000;
  await build.query("CREATE INDEX ON model_call_hours (workspace_id, hour)");
  await build.query("VACUUM ANALYZE");
  const size = async (sql: string, params: unknown[] = []) =>
    (await build.query(sql, params)).rows;
  say(
    `PostgreSQL ${(await size("SHOW server_version"))[0]?.server_version}, ` +
      `shared_buffers ${(await size("SHOW shared_buffers"))[0]?.shared_buffers}, ` +
      `work_mem ${(await size("SHOW work_mem"))[0]?.work_mem}`,
    "",
    "| 것 | 줄 | 크기 |",
    "|---|---:|---:|",
  );
  for (const table of [
    "model_calls",
    "model_call_hours",
    "provider_usage",
    "sessions",
  ]) {
    const [row] = await size(
      `SELECT count(*)::text AS rows, pg_size_pretty(pg_table_size('${table}')) AS bytes FROM ${table}`,
    );
    say(`| ${table} | ${row?.rows} | ${row?.bytes} |`);
  }
  for (const row of await size(
    "SELECT indexrelname AS name, pg_size_pretty(pg_relation_size(indexrelid)) AS bytes FROM pg_stat_user_indexes WHERE relname IN ('model_calls', 'model_call_hours') ORDER BY 1",
  )) {
    say(`| 색인 ${row.name} | | ${row.bytes} |`);
  }
  say(`합계 표를 한 번에 만드는 데 ${tallySeconds.toFixed(0)}초`, "");
  await build.end();

  const sides = [
    sideOf("bare", bare.url),
    sideOf("indexed", indexed.url),
  ] as const;
  const roomy = sideOf("indexed", indexed.url, "-c work_mem=64MB");
  const [before, after] = sides;
  try {
    // Reads.
    const until = seeded.until;
    const HOUR = 3_600_000;
    const periods: {
      name: string;
      period: ModelCallPeriod;
      buckets: number;
    }[] = [
      { name: "1시간", hours: 1, buckets: 60 },
      { name: "6시간", hours: 6, buckets: 72 },
      { name: "24시간", hours: 24, buckets: 48 },
      { name: "7일", hours: 168, buckets: 84 },
      { name: "30일", hours: 720, buckets: 60 },
    ].map(({ name, hours, buckets }) => ({
      name,
      period: { since: new Date(until.getTime() - hours * HOUR), until },
      buckets,
    }));
    const readers = Object.entries(seeded.readers) as [
      string,
      ModelCallReader,
    ][];
    const failed: ModelCallFilter = { outcomes: ["failed", "interrupted"] };
    say(
      "### 읽기",
      "",
      "| 조회 | 기간 | 보는 사람 | 호출 | 색인 없음 p50 | p95 | 색인 p50 | p95 |",
      "|---|---|---|---:|---:|---:|---:|---:|",
    );
    const compare = async (
      title: string,
      where: string,
      who: string,
      read: (side: Side) => Promise<unknown>,
      calls = "",
    ) => {
      // Without an index each read is of the whole table: fewer runs tell it.
      const [slow] = await inTurn([() => read(before)], Math.min(RUNS, 5));
      const [fast] = await inTurn([() => read(after)], RUNS);
      await read(after);
      await explain(`${title} · ${where} · ${who}`, after);
      say(
        `| ${title} | ${where} | ${who} | ${calls} | ${spread(slow ?? [])} | ${spread(fast ?? [])} |`,
      );
    };
    for (const { name, period, buckets } of periods) {
      for (const [who, reader] of readers) {
        const summary = (side: Side, filter: ModelCallFilter = {}) =>
          modelCallSummary(side.db, reader, period, filter, buckets);
        const counted = (await summary(after)).counts.ends;
        const calls = String(counted.reduce((sum, end) => sum + end.calls, 0));
        await compare(
          "합계, 그래프, 거르기의 수",
          name,
          who,
          (side) => summary(side),
          calls,
        );
        const page = (
          side: Side,
          sort: "recent" | "longest",
          filter: ModelCallFilter,
          from?: ModelCallRow,
        ) =>
          modelCallPage(side.db, reader, period, filter, {
            sort,
            limit: 21,
            ...(from && { after: from }),
          });
        await compare("목록, 최근 순", name, who, (side) =>
          page(side, "recent", {}),
        );
        await compare("연결 상태, 붐빈 시간", name, who, (side) =>
          modelCallHealth(side.db, reader, period),
        );
        if (name === "7일") {
          await compare("평소", name, who, (side) =>
            modelCallUsual(
              side.db,
              reader,
              { connectionId: "connection-1", model: "model-1" },
              until,
            ),
          );
        }
        if (name === "30일") {
          await compare("목록, 실패만", name, who, (side) =>
            page(side, "recent", failed),
          );
          await compare("목록, 오래 걸린 순", name, who, (side) =>
            page(side, "longest", {}),
          );
          let from: ModelCallRow | undefined;
          for (let nth = 0; nth < 20; nth += 1) {
            from = (await page(after, "recent", {}, from)).at(-1) ?? from;
          }
          if (from !== undefined) {
            await compare("목록, 21쪽째", name, who, (side) =>
              page(side, "recent", {}, from),
            );
          }
        }
      }
    }
    const [all] = readers;
    if (all === undefined) throw new Error("no reader");
    const [who, reader] = all;
    const thirty = periods.at(-1);
    if (thirty === undefined) throw new Error("no period");
    const [sample] = await modelCallPage(
      after.db,
      reader,
      thirty.period,
      {},
      {
        sort: "recent",
        limit: 1,
      },
    );
    if (!sample?.sessionId || !sample.attemptId || !sample.providerRequestId)
      throw new Error("no session's call to look for");
    for (const [title, of] of [
      ["호출 번호로 찾기", { exchangeId: sample.exchangeId }],
      ["시도 번호로 찾기", { attemptId: sample.attemptId }],
      [
        "턴 번호로 찾기",
        { sessionId: sample.sessionId, turnSequence: sample.turnSequence ?? 1 },
      ],
      ["요청 번호로 찾기", { providerRequestId: sample.providerRequestId }],
    ] as const) {
      await compare(title, "모든 때", who, (side) =>
        modelCallsNumbered(side.db, reader, of, 50),
      );
    }

    // Other shapes of the longest read.
    say(
      "",
      "### 30일의 합계를 다른 방법으로",
      "",
      "| 방법 | 보는 사람 | p50 | p95 |",
      "|---|---|---:|---:|",
    );
    for (const [name, one] of readers) {
      const [plain, large] = await inTurn(
        [after, roomy].map(
          (side) => () =>
            modelCallSummary(side.db, one, thirty.period, {}, thirty.buckets),
        ),
        RUNS,
      );
      say(`| 색인, work_mem 기본 | ${name} | ${spread(plain ?? [])} |`);
      say(`| 색인, work_mem 64MB | ${name} | ${spread(large ?? [])} |`);
      // The product's own statement, its cells read from the tally instead and
      // the wait for the first response, which a tally has not, left out.
      const { text, params } = roomy.last;
      const waits = text.lastIndexOf("UNION ALL");
      const tallied = text
        .slice(0, waits)
        .replace('FROM "model_calls" c', 'FROM "model_call_hours" c')
        .replace("count(*) AS calls", "sum(c.calls) AS calls")
        .replaceAll("c.ended_at", "c.hour");
      const used = Math.max(
        ...[...tallied.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])),
      );
      const rows = await inTurn(
        [
          async () => {
            const client = await after.pool.connect();
            try {
              await client.query("BEGIN; SET LOCAL jit = off");
              await client.query(tallied, params.slice(0, used));
              await client.query("COMMIT");
            } finally {
              client.release();
            }
          },
        ],
        RUNS,
      );
      say(
        `| 한 시간 합계 표, 첫 응답 없이 | ${name} | ${spread(rows[0] ?? [])} |`,
      );
      Object.assign(after.last, {
        text: tallied,
        params: params.slice(0, used),
      });
      await explain(`합계 표 · 30일 · ${name}`, after);
    }
    const tokens = await inTurn(
      [
        () =>
          after.pool.query(
            `SELECT width_bucket(extract(epoch FROM c.ended_at)::float8, $2::float8, $3::float8, 60) AS bucket,
              sum(u.input_tokens), sum(u.output_tokens), sum(u.cache_read_input_tokens)
            FROM model_calls c JOIN provider_usage u ON u.exchange_id = c.exchange_id
            WHERE c.workspace_id = $1 AND c.ended_at >= to_timestamp($2::float8) AND c.ended_at < to_timestamp($3::float8)
            GROUP BY 1`,
            [
              reader.workspaceId,
              thirty.period.since.getTime() / 1_000,
              until.getTime() / 1_000,
            ],
          ),
      ],
      Math.min(RUNS, 5),
    );
    say(
      `| 토큰을 돈의 줄과 이어 더하기 | ${who} | ${spread(tokens[0] ?? [])} |`,
    );

    // Writes: the product's own, against a call the money's rows hold.
    say(
      "",
      "### 기록하기(recordModelCall)",
      "",
      "| 상황 | 색인 없음 p50 | p95 | 색인 p50 | p95 |",
      "|---|---:|---:|---:|---:|",
    );
    const calls = seeded.open;
    const record = (side: Side, nth: number) => {
      const call = calls[nth];
      if (call === undefined) throw new Error("no open call left");
      return recordModelCall(side.db, {
        exchangeId: call.exchangeId,
        owner: {
          sessionId: call.sessionId,
          attemptId: call.attemptId,
          title: false,
        },
        model: "model-1",
        endedAs: "succeeded",
        httpStatus: 200,
        streamError: null,
        providerRequestId: `req_${randomUUID()}`,
        providerMessageId: `msg_${randomUUID()}`,
        firstHeaderMs: 900,
        durationMs: 9_000,
        endedAgoMs: 5,
      });
    };
    let nth = 0;
    const lone = sides.map((): number[] => []);
    for (let run = 0; run < 500; run += 1, nth += 1) {
      for (const [index, side] of sides.entries()) {
        lone[index]?.push(await timed(() => record(side, nth)));
      }
    }
    say(`| 하나씩 | ${lone.map(spread).join(" | ")} |`);
    for (const together of [20, 100]) {
      const each = sides.map((): number[] => []);
      const whole = sides.map((): number[] => []);
      for (let run = 0; run < 10; run += 1, nth += together) {
        for (const [index, side] of sides.entries()) {
          whole[index]?.push(
            await timed(() =>
              Promise.all(
                Array.from({ length: together }, async (_, more) => {
                  each[index]?.push(
                    await timed(() => record(side, nth + more)),
                  );
                }),
              ),
            ),
          );
        }
      }
      say(
        `| ${together}개가 함께 끝남, 한 건 | ${each.map(spread).join(" | ")} |`,
      );
      say(
        `| ${together}개가 함께 끝남, 모두 | ${whole.map(spread).join(" | ")} |`,
      );
    }
  } finally {
    await Promise.all([...sides, roomy].map((side) => side.pool.end()));
  }
} finally {
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.md"), `${report.join("\n")}\n`);
  await writeFile(join(out, "plans.txt"), `${plans.join("\n")}\n`);
  for (const copy of copies.reverse()) await copy.drop();
}
