// argv: database, sessions. Migrates and fills it; the cookies go to stdout.
import * as schema from "@werft-ai/db";
import { migrateDatabase } from "@werft-ai/db/migrate";
import { DEFAULT_AGENT_BUDGETS_SQL } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { seed } from "./seed.ts";

const [database, sessions] = process.argv.slice(2);
const url = `postgresql://postgres@127.0.0.1:5432/${database}`;
await migrateDatabase(url);
const pool = new Pool({ connectionString: url, max: 1 });
await pool.query(DEFAULT_AGENT_BUDGETS_SQL);
const people = await seed(drizzle(pool, { schema }) as never, Number(sessions));
await pool.query("VACUUM ANALYZE");
await pool.end();
console.log(JSON.stringify(people));
