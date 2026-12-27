import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "./schema.ts";

/**
 * The relations are not typed: nothing reads through `db.query`, and comparing
 * every table's takes the compiler past its instantiation limit (TS2589).
 */
// biome-ignore lint/suspicious/noExplicitAny: any other type is compared table by table.
export type Database = PgDatabase<PgQueryResultHKT, typeof schema, any>;
