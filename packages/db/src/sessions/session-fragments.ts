import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

declare const fragmentKind: unique symbol;

/**
 * A piece of SQL another domain hands a sessions command, of one kind of a
 * closed list. A kind is never taken for another: each has its own type,
 * made only by its function below.
 */
type Fragment<Kind extends string> = SQL & {
  readonly [fragmentKind]: Kind;
};

/** A test of the statement's rows, true or false. */
export type Condition = Fragment<"condition">;
/** A JOIN clause: the tables a statement reads beside its own. */
export type Join = Fragment<"join">;
/** The select list a statement returns. */
export type Columns = Fragment<"columns">;
/** An ORDER BY clause, with its LIMIT if any. */
export type Order = Fragment<"order">;

export const condition = (text: SQL) => text as Condition;
export const joinOn = (text: SQL) => text as Join;
export const columns = (text: SQL) => text as Columns;
export const orderBy = (text: SQL) => text as Order;

const dialect = new PgDialect();

/**
 * Whether a fragment is missing: none given, or one whose text is empty,
 * which a command takes as none.
 */
export const missing = (fragment: SQL | undefined): fragment is undefined =>
  fragment === undefined || dialect.sqlToQuery(fragment).sql.trim() === "";
