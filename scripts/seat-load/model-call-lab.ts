/** TEMPORARY: the long reads under planner settings, to choose among them. */
import { mkdir, writeFile } from "node:fs/promises";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../../packages/db/src/queries.ts";
import {
  modelCallHealth,
  modelCallPage,
  modelCallSummary,
} from "../../packages/db/src/usage/model-call-reads.ts";
import { seedModelCalls } from "./model-call-seed.ts";

const adminUrl = process.env.BENCH_ADMIN_URL ?? "";
const out = "bench-out";
const base = await createTempDatabase({
  adminUrl,
  prefix: "callslab",
  migrate: true,
});
const seedPool = new Pool({
  connectionString: base.url,
  max: 1,
  options:
    "-c session_replication_role=replica -c synchronous_commit=off -c maintenance_work_mem=1GB -c work_mem=256MB",
});
const names = [
  "model_calls_workspace_idx",
  "model_calls_session_idx",
  "model_calls_provider_request_idx",
];
const definitions = (
  await seedPool.query(
    "SELECT indexdef FROM pg_indexes WHERE indexname = ANY($1)",
    [names],
  )
).rows.map((row) => String(row.indexdef));
for (const name of names) await seedPool.query(`DROP INDEX ${name}`);
const seeded = await seedModelCalls(
  (text, params) => seedPool.query(text, params),
  { people: 1_000, calls: 50, days: 90 },
);
await seedPool.query(
  "CREATE TEMP TABLE newest AS SELECT * FROM model_calls ORDER BY ended_at DESC LIMIT 1000000",
);
await seedPool.query(
  "DELETE FROM model_calls WHERE exchange_id IN (SELECT exchange_id FROM newest)",
);
for (const definition of definitions) await seedPool.query(definition);
await seedPool.query("VACUUM");
await seedPool.query(
  "INSERT INTO model_calls SELECT * FROM newest ORDER BY ended_at",
);
await seedPool.query("ANALYZE");

const PARALLEL = "-c parallel_setup_cost=0 -c parallel_tuple_cost=0";
const settings: [string, string][] = [
  ["기본", ""],
  ["work_mem 32MB", "-c work_mem=32MB"],
  ["나눠 세기", PARALLEL],
  ["나눠 세기, 32MB", `${PARALLEL} -c work_mem=32MB`],
];
const period = {
  since: new Date(seeded.until.getTime() - 30 * 86_400_000),
  until: seeded.until,
};
const report = ["| 상태 | 설정 | 조회 | 보는 사람 | 가운데 ms | 문장마다 ms |"];
const plans: string[] = [];
for (const state of ["vacuum 전", "vacuum 뒤"]) {
  if (state === "vacuum 뒤") await seedPool.query("VACUUM model_calls");
  for (const [setting, options] of settings) {
    const pool = new Pool({ connectionString: base.url, max: 4, options });
    const sent: { text: string; params: unknown[] }[] = [];
    const db = drizzle(pool, {
      logger: {
        logQuery(text, params) {
          if (/^\s*(WITH|SELECT)/i.test(text)) sent.push({ text, params });
        },
      },
    }) as unknown as Database;
    for (const [who, reader] of Object.entries(seeded.readers)) {
      const page = (sort: "recent" | "longest") =>
        modelCallPage(db, reader, period, {}, { sort, limit: 21 });
      const reads: Record<string, () => Promise<unknown>> = {
        합계: () => modelCallSummary(db, reader, period, {}, 60),
        상태: () => modelCallHealth(db, reader, period),
        "최근 순": () => page("recent"),
        "오래 걸린 순": () => page("longest"),
      };
      for (const [read, run] of Object.entries(reads)) {
        const times: number[] = [];
        for (let nth = 0; nth < 6; nth += 1) {
          sent.length = 0;
          const from = performance.now();
          await run();
          if (nth > 0) times.push(performance.now() - from);
        }
        const each: number[] = [];
        const client = await pool.connect();
        await client.query("BEGIN; SET LOCAL jit = off");
        for (const { text, params } of [...sent]) {
          const { rows } = await client.query(
            `EXPLAIN (ANALYZE, BUFFERS) ${text}`,
            params,
          );
          const lines = rows.map((row) => String(row["QUERY PLAN"]));
          each.push(
            Math.round(
              Number(/Execution Time: ([\d.]+)/.exec(lines.at(-1) ?? "")?.[1]),
            ),
          );
          plans.push(
            `### ${state} · ${setting} · ${read} · ${who} · ${each.length}`,
            ...lines.map((line) => line.slice(0, 240)),
            "",
          );
        }
        await client.query("ROLLBACK");
        client.release();
        const middle = [...times].sort((a, b) => a - b)[2] ?? 0;
        report.push(
          `| ${state} | ${setting} | ${read} | ${who} | ${Math.round(middle)} | ${each.join(", ")} |`,
        );
        console.error(report.at(-1));
      }
    }
    await pool.end();
  }
}
await seedPool.end();
await mkdir(out, { recursive: true });
await writeFile(`${out}/lab.md`, `${report.join("\n")}\n`);
await writeFile(`${out}/lab-plans.txt`, `${plans.join("\n")}\n`);
await base.drop();
