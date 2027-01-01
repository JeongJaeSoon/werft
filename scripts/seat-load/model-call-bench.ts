/**
 * What the model call screen's reads and the write of a call's record cost on
 * a workspace with millions of calls, on one throwaway PostgreSQL. Two copies
 * of one seeded database are timed: `bare` has the table with its primary key
 * alone, `indexed` the indexes of the schema. The newest hundredth of the
 * calls goes in after the last vacuum, as many as autovacuum lets wait.
 *
 *   BENCH_ADMIN_URL=<server url> bun run scripts/seat-load/model-call-bench.ts --out <folder> \
 *     [--people 1000] [--calls 50] [--days 90] [--runs 15] [--only <reads' titles, a pattern>] [--bare no]
 *
 * A workspace's day is `people` sessions, one a person, of `calls` calls each:
 * five turns of ten calls. That is a guess, on the high side for a company of
 * that size, not a figure read from an installation. Another workspace
 * holds a third as many. The databases it makes are dropped at the end.
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ModelCallFilter,
  ModelCallPeriod,
  ModelCallReader,
  ModelCallRow,
  ModelCallSort,
} from "@werft-ai/platform";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { addUpModelCallDays } from "../../packages/db/src/limits/model-call-days.ts";
import { recordModelCall } from "../../packages/db/src/limits/model-calls.ts";
import type { Database } from "../../packages/db/src/queries.ts";
import * as schema from "../../packages/db/src/schema.ts";
import {
  modelCallHealth,
  modelCallPage,
  modelCallSummary,
  modelCallsNumbered,
  modelCallTook,
  modelCallUsual,
} from "../../packages/db/src/usage/model-call-reads.ts";
import {
  createPostgresModelCallStore,
  modelCallBusy,
  modelCallChunk,
} from "../../packages/db/src/usage/model-call-store.ts";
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
const ONLY = new RegExp(args.get("--only") ?? "");
const log = (...parts: unknown[]) =>
  console.error("[model-call-bench]", ...parts);

const quantile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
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
  /** The reads sent, to explain them as they ran. */
  sent: { text: string; params: unknown[] }[];
};

function sideOf(name: Side["name"], url: string): Side {
  const pool = new Pool({ connectionString: url, max: 10 });
  const sent: Side["sent"] = [];
  const db = drizzle(pool, {
    schema,
    logger: {
      logQuery(text, params) {
        if (/^\s*(WITH|SELECT|SET LOCAL)/i.test(text)) {
          sent.push({ text, params });
        }
      },
    },
  }) as unknown as Database;
  return { name, pool, db, sent };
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
    // Each statement is explained as it was sent, with its own settings.
    await client.query("SAVEPOINT settings");
    let settled = false;
    for (const [index, { text, params }] of side.sent.entries()) {
      if (/^\s*SET LOCAL/i.test(text)) {
        if (settled) await client.query("ROLLBACK TO settings");
        settled = false;
        await client.query(text);
        continue;
      }
      settled = true;
      const { rows } = await client.query(
        `EXPLAIN (ANALYZE, BUFFERS) ${text}`,
        params,
      );
      plans.push(
        `### ${title} · ${index + 1}`,
        // A list of places runs to a megabyte.
        ...rows.map((row) => String(row["QUERY PLAN"]).slice(0, 300)),
        "",
      );
    }
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
}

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
    "model_calls_conversation_idx",
    "model_calls_requester_idx",
    "model_calls_rest_idx",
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
    for (const name of drops) await seedPool.query(`DROP INDEX ${name}`);
    seeded = await seedModelCalls(
      (text, params) => seedPool.query(text, params),
      scale,
    );
    await seedPool.query("VACUUM ANALYZE");
    log("seeded");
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
  await build.query("SET session_replication_role = replica");
  await build.query("SET synchronous_commit = off");
  await build.query(
    `CREATE TEMP TABLE newest AS SELECT * FROM model_calls
     ORDER BY ended_at DESC LIMIT (SELECT count(*) / 100 FROM model_calls)`,
  );
  await build.query(
    "DELETE FROM model_calls WHERE exchange_id IN (SELECT exchange_id FROM newest)",
  );
  await build.query("VACUUM");
  await build.query(
    "INSERT INTO model_calls SELECT * FROM newest ORDER BY ended_at",
  );
  await build.query("ANALYZE");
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
  for (const table of ["model_calls", "provider_usage", "sessions"]) {
    const [row] = await size(
      `SELECT count(*)::text AS rows, pg_size_pretty(pg_table_size('${table}')) AS bytes FROM ${table}`,
    );
    say(`| ${table} | ${row?.rows} | ${row?.bytes} |`);
  }
  for (const row of await size(
    "SELECT indexrelname AS name, pg_size_pretty(pg_relation_size(indexrelid)) AS bytes FROM pg_stat_user_indexes WHERE relname = 'model_calls' ORDER BY 1",
  )) {
    say(`| 색인 ${row.name} | | ${row.bytes} |`);
  }

  const sides = [
    sideOf("bare", bare.url),
    sideOf("indexed", indexed.url),
  ] as const;
  const [before, after] = sides;
  try {
    const added: { added: number; rewritten: number }[] = [];
    const addUp = async () => {
      added.push(await addUpModelCallDays(after.db, { budgetMs: 3_600_000 }));
    };
    const [every, again] = [await timed(addUp), await timed(addUp)];
    await build.query("VACUUM ANALYZE");
    for (const table of [
      "model_call_added_days",
      "model_call_day_places",
      "model_call_day_sums",
      "model_call_day_hours",
    ]) {
      const [row] = await size(
        `SELECT count(*)::text AS rows, pg_size_pretty(pg_total_relation_size('${table}')) AS bytes,
           round(pg_total_relation_size('${table}')::numeric / (SELECT count(*) FROM model_calls), 1) AS each
         FROM ${table}`,
      );
      say(
        `| ${table} (색인까지, 호출 하나에 ${row?.each} B) | ${row?.rows} | ${row?.bytes} |`,
      );
    }
    const days = Math.max(added[0]?.added ?? 0, 1);
    say(
      "",
      `모으기: 모든 날 ${Math.round(every)} ms, 하루 평균 ${Math.round(every / days)} ms, 다시 세기 ${Math.round(again)} ms, ${JSON.stringify(added)}`,
      "",
    );
    await build.end();
    // Reads.
    const until = seeded.until;
    const HOUR = 3_600_000;
    const periods: {
      name: string;
      period: ModelCallPeriod;
      buckets: number;
    }[] = [
      { name: "1시간", hours: 1, buckets: 12 },
      { name: "6시간", hours: 6, buckets: 24 },
      { name: "24시간", hours: 24, buckets: 24 },
      { name: "7일", hours: 168, buckets: 28 },
      { name: "30일", hours: 720, buckets: 30 },
    ].map(({ name, hours, buckets }) => {
      // A month is of whole days, as the screen asks for it.
      const daily = hours === 720;
      const day = 24 * HOUR;
      const end = daily
        ? new Date((Math.floor(until.getTime() / day) + 1) * day)
        : until;
      const since = new Date(end.getTime() - hours * HOUR);
      return { name, period: { since, until: end, daily }, buckets };
    });
    const readers = Object.entries(seeded.readers) as [
      string,
      ModelCallReader,
    ][];
    for (const [who, reader] of readers.slice(0, 1)) {
      const month = periods.at(-1)?.period;
      const filter = { kinds: ["session" as const] };
      const page = { sort: "recent" as const, limit: 1 };
      if (
        month === undefined ||
        (await modelCallPage(after.db, reader, month, filter, page)).length ===
          0
      ) {
        throw new Error(`${who} sees no session's call: the seed is stale`);
      }
    }
    const failed: ModelCallFilter = {
      results: ["busy", "refused", "model_error", "interrupted"],
    };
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
      if (!ONLY.test(title)) return;
      // Without an index each read is of the whole table: its longest period
      // tells of the others, and fewer runs do.
      const [slow] =
        args.get("--bare") !== "no" && ["30일", "모든 때"].includes(where)
          ? await inTurn([() => read(before)], Math.min(RUNS, 3))
          : [];
      const [fast] = await inTurn([() => read(after)], RUNS);
      after.sent.length = 0;
      await read(after);
      await explain(`${title} · ${where} · ${who}`, after);
      say(
        `| ${title} | ${where} | ${who} | ${calls} | ${slow ? spread(slow) : "- | -"} | ${spread(fast ?? [])} |`,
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
          sort: ModelCallSort,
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
        await compare("걸린 시간의 중앙값", name, who, (side) =>
          modelCallTook(side.db, reader, period, {}),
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
          const { agents, connections } = (await summary(after)).counts;
          for (const [title, filter] of Object.entries<ModelCallFilter>({
            에이전트: {
              agentIds: agents.flatMap(({ key }) => key ?? []).slice(0, 1),
            },
            모델: { models: ["model-1"] },
            연결: {
              connectionIds: connections
                .flatMap(({ key }) => key ?? [])
                .slice(0, 1),
            },
            실패만: failed,
            "10초 넘게": { slow: true },
            "모델과 실패": { models: ["model-1"], ...failed },
            "모델 이름의 글자": { text: "MODEL-1" },
            "세션 제목의 글자": { text: "WEEKLY" },
            "거의 모든 제목의 글자": { text: "session" },
            "없는 글자": { text: "no such name" },
          })) {
            await compare(`합계, 거르개 ${title}`, name, who, (side) =>
              summary(side, filter),
            );
          }
          const common = { text: "session" };
          await compare(
            "걸린 시간의 중앙값, 거의 모든 제목의 글자",
            name,
            who,
            (side) => modelCallTook(side.db, reader, period, common),
          );
          for (const [title, filter] of [
            ["붐빈 때의 수", {}],
            ["붐빈 때의 수, 거의 모든 제목의 글자", common],
          ] as const) {
            const spell = {
              connectionIds: connections.flatMap(({ key }) => key ?? []),
              model: "model-1",
              since: period.since,
              until: period.until,
            };
            await compare(title, name, who, (side) =>
              modelCallBusy(side.db, reader, [spell], filter, period.until),
            );
          }
          await compare("목록, 거의 모든 제목의 글자", name, who, (side) =>
            page(side, "recent", common),
          );
          await compare(
            "목록, 오래 걸린 순, 거의 모든 제목의 글자",
            name,
            who,
            (side) => page(side, "longest", common),
          );
          await compare("목록, 실패만", name, who, (side) =>
            page(side, "recent", failed),
          );
          await compare("목록, 없는 글자", name, who, (side) =>
            page(side, "recent", { text: "no such name" }),
          );
          await compare("목록, CSV의 첫 천 건", name, who, (side) =>
            modelCallChunk(side.db, reader, period, {}, { limit: 1_000 }),
          );
          await compare("목록, 오래 걸린 순", name, who, (side) =>
            page(side, "longest", {}),
          );
          await compare("목록, 토큰이 많은 순", name, who, (side) =>
            page(side, "most_tokens", {}),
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
    // The days' answers beside the calls' own, to the letter; then again once
    // shares are changed after the days were added up, both ways.
    const toldOf = async (of: ModelCallReader) => {
      let unlike = 0;
      const onUnlike = () => {
        unlike += 1;
      };
      const { period, buckets } = thirty;
      const answers = [];
      for (const filter of [
        {},
        failed,
        { text: "MODEL-1" },
        { text: "session" },
      ]) {
        answers.push(
          await modelCallSummary(
            after.db,
            of,
            period,
            filter,
            buckets,
            onUnlike,
          ),
        );
      }
      answers.push(
        await modelCallHealth(after.db, of, period, period, onUnlike),
      );
      return { text: JSON.stringify(answers), unlike };
    };
    const sameAsCalls = async (when: string) => {
      const told: [string, { text: string; unlike: number }][] = [];
      for (const [name, of] of readers) told.push([name, await toldOf(of)]);
      const pool = after.pool;
      await pool.query(
        "CREATE TABLE kept_days AS SELECT * FROM model_call_added_days",
      );
      await pool.query("TRUNCATE model_call_added_days");
      for (const [name, { text, unlike }] of told) {
        const same = (await toldOf(readerOf(name))).text === text;
        say(
          `- ${when}, ${name}: 원자료와 ${same ? "같음" : "**다름**"}, 모은 값을 못 쓴 횟수 ${unlike}`,
        );
        if (!same || unlike > 0) process.exitCode = 1;
      }
      await pool.query(
        "INSERT INTO model_call_added_days SELECT * FROM kept_days",
      );
      await pool.query("DROP TABLE kept_days");
    };
    const readerOf = (name: string) => {
      const found = readers.find(([of]) => of === name)?.[1];
      if (found === undefined) throw new Error(`no reader ${name}`);
      return found;
    };
    if (ONLY.test("합계")) {
      say("", "### 모은 값과 원자료", "");
      await sameAsCalls("모은 그대로");
      let narrowed = 0;
      for (const percent of [1, 10]) {
        // Sessions the workspace sees, then as many in a hundred of the rest.
        const change = await after.pool.query(
          `WITH drawn AS (SELECT s.id, s.owner_id, s.workspace_id, sh.session_id IS NOT NULL AS closed,
              mod(abs(hashtext(s.id::text)), 100) AS nth
            FROM sessions s LEFT JOIN session_shares sh ON sh.session_id = s.id),
          opened AS (DELETE FROM session_shares USING drawn
            WHERE session_shares.session_id = drawn.id AND closed AND nth >= $1 AND nth < $2),
          closed AS (INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
            SELECT id, owner_id, workspace_id, 'people' FROM drawn
            WHERE NOT closed AND nth >= $1 AND nth < $2 RETURNING 1)
          SELECT count(*)::integer AS closed FROM closed`,
          [narrowed, percent],
        );
        narrowed = percent;
        await after.pool.query("VACUUM ANALYZE session_shares");
        say(
          "",
          `${percent}%: 이번에 닫은 세션 ${change.rows[0]?.closed}개`,
          "",
          "| 조회 | 기간 | 보는 사람 | 호출 | 색인 없음 p50 | p95 | 색인 p50 | p95 |",
          "|---|---|---|---:|---:|---:|---:|---:|",
        );
        const { period, buckets } = thirty;
        const on = `30일, ${percent}% 바뀜`;
        await compare("합계, 그래프, 거르기의 수", on, who, (side) =>
          modelCallSummary(side.db, reader, period, {}, buckets),
        );
        await compare("합계, 거르개 실패만", on, who, (side) =>
          modelCallSummary(side.db, reader, period, failed, buckets),
        );
        await compare("연결 상태, 붐빈 시간", on, who, (side) =>
          modelCallHealth(side.db, reader, period),
        );
        await sameAsCalls(`${percent}% 바뀜`);
      }
    }
    const sample = (
      await modelCallPage(
        after.db,
        reader,
        thirty.period,
        { kinds: ["session"] },
        { sort: "recent", limit: 100 },
      )
    ).find((call) => call.attemptId && call.providerRequestId);
    if (!sample?.sessionId || !sample.attemptId || !sample.providerRequestId)
      throw new Error("no session's call to look for");
    for (const [title, of] of [
      ["호출 번호로 찾기", { exchangeId: sample.exchangeId }],
      ["시도 번호로 찾기", { attemptId: sample.attemptId }],
      ["세션 번호로 찾기", { sessionId: sample.sessionId }],
      ["요청 번호로 찾기", { providerRequestId: sample.providerRequestId }],
    ] as const) {
      await compare(title, "모든 때", who, (side) =>
        modelCallsNumbered(side.db, reader, of, 50),
      );
    }
    await compare("같은 자리의 앞뒤 호출", "모든 때", who, (side) =>
      createPostgresModelCallStore(side.db).near(reader, sample, 5),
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
        inputTokens: 900,
        outputTokens: 400,
        cacheCreationInputTokens: 1_500,
        cacheReadInputTokens: 40_000,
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
    await Promise.all(sides.map((side) => side.pool.end()));
  }
} finally {
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.md"), `${report.join("\n")}\n`);
  await writeFile(join(out, "plans.txt"), `${plans.join("\n")}\n`);
  for (const copy of copies.reverse()) await copy.drop();
}
