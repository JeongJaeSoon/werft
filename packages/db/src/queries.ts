import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "./schema.ts";

/**
 * Its third argument types `db.query`, which nothing uses. Left to be read
 * from the schema, each database handed to one of these is compared table by
 * table with every export of this package, which is past what tsc will do.
 */
// biome-ignore lint/suspicious/noExplicitAny: only `any` is compared with nothing.
export type Database = PgDatabase<PgQueryResultHKT, typeof schema, any>;
