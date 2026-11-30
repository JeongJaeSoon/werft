import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fragmentProblems, isFragmentFile } from "./a2-fragments.ts";

const root = join(import.meta.dir, "..");

const header = [
  'import { sql } from "drizzle-orm";',
  'import { columns, condition, expression, joinOn, orderBy, turnSince, type Condition } from "../sessions/index.ts";',
  'import { handOffClosing } from "../conversations/standalone-tasks.ts";',
  'import * as wache from "../conversations/index.ts";',
].join("\n");
const fileOf = (...body: string[]) => [header, ...body].join("\n");

describe("A2 fragments", () => {
  test("a fragment written in its call, of plain reads, values and same-file SQL, passes", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/clean.ts": fileOf(
          "const one = sql`SELECT 1`;",
          "const own = (id: string) => sql`s.id = ${id}::uuid`;",
          "export const of = (route: { id: string; dm: boolean }) => ({",
          "  join: joinOn(sql`JOIN session_links sl ON sl.session_id = s.id ${route.dm ? sql`AND sl.role = 'primary'` : sql``}`),",
          '  columns: columns(sql`sl.channel_id, ${sql.raw("sl.thread_id")}`),',
          "  order: orderBy(sql`ORDER BY sl.created_at DESC LIMIT 1`),",
          "  guard: condition(sql`EXISTS (${one}) AND ${own(route.id)} AND ${turnSince(expression(sql`sl.session_id`), expression(sql`sl.created_at`))}`),",
          "  // An updated_at column, a quoted 'update' and a comment are no write.",
          "  quiet: condition(sql`sl.updated_at > now() AND sl.note <> 'update' -- delete`),",
          "  // A list's items are comma separated: no two words of one lock.",
          "  listed: condition(sql`s.mode IN ${[sql`'a' SKIP`, sql`LOCKED`]}`),",
          "});",
          'new URLSearchParams().append("a", "b");',
        ),
        // Tests and files outside the fragment domains are not read.
        "packages/db/src/surface/clean.test.ts": fileOf(
          "condition(sql`true FOR UPDATE`);",
        ),
        "packages/db/src/sessions/kiel.ts": fileOf(
          "condition(sql`true FOR UPDATE`);",
        ),
      }),
    ).toEqual([]);
  });

  test("a fragment that locks or writes, of SQL from another file, or cast fails", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/dirty.ts": fileOf(
          "const locking = () => sql`FOR SHARE`;",
          "export const of = (text: string, made: SQL) => [",
          "  orderBy(sql`ORDER BY s.id FOR UPDATE OF s`),",
          "  condition(sql`pg_try_advisory_xact_lock(1) AND true`),",
          "  condition(sql`EXISTS (SELECT 1 FROM t ${locking()})`),",
          "  condition(sql`${true ? sql`NOWAIT` : sql``}`),",
          "  joinOn(sql`JOIN x ON true; DELETE FROM sessions`),",
          "  condition(made),",
          "  condition(sql`${handOffClosing()}`),",
          "  condition(sql`${sql.raw(text)}`),",
          "  sql`true` as Condition,",
          "  turnSince(sql`sl.session_id FOR UPDATE`, sql`now()`),",
          "  condition(sql`${wache.dmTaskHere(sql.raw(text), null, null)}`),",
          "  condition(sql`${made} AND ${text}`),",
          "];",
        ),
      }),
    ).toEqual([
      "packages/db/src/surface/dirty.ts:7: the orderBy fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/dirty.ts:8: the condition fragment locks or writes (pg_try_advisory_xact_lock)",
      "packages/db/src/surface/dirty.ts:9: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/dirty.ts:10: the condition fragment locks or writes (NOWAIT)",
      "packages/db/src/surface/dirty.ts:11: the joinOn fragment locks or writes (DELETE)",
      "packages/db/src/surface/dirty.ts:12: condition takes a sql template written in its call",
      "packages/db/src/surface/dirty.ts:13: handOffClosing from packages/db/src/conversations/standalone-tasks.ts is SQL not written here",
      "packages/db/src/surface/dirty.ts:14: sql.raw of text not written here",
      "packages/db/src/surface/dirty.ts:15: a cast to Condition; make it with its function",
      "packages/db/src/surface/dirty.ts:16: SQL given to turnSince locks or writes (FOR UPDATE)",
      "packages/db/src/surface/dirty.ts:17: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/dirty.ts:17: sql.raw of text not written here",
      "packages/db/src/surface/dirty.ts:17: wache from packages/db/src/conversations/index.ts is SQL not written here",
      "packages/db/src/surface/dirty.ts:18: made is a parameter that can be SQL: take a kind the sessions domain makes",
    ]);
  });

  test("a way around the check fails: a maker by another name, split words, a hidden branch, SQL by another type", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/around.ts": fileOf(
          'import { condition as when } from "../sessions/index.ts";',
          'import { expression as value } from "../conversations/index.ts";',
          'import * as kiel from "../sessions/index.ts";',
          "export { condition };",
          'export * from "../sessions/index.ts";',
          "const make = condition;",
          "const viaSpace = kiel.condition(sql`true`);",
          "const spread = { ...kiel };",
          "type Text = SQL;",
          "type Guard = Condition;",
          "declare const own: unique symbol; type Own = SQL & { readonly [own]: true };",
          "const parts = { lock: sql`FOR UPDATE` };",
          "const lockish = () => sql`FOR SHARE`;",
          "const grown = sql`true`;",
          "grown.append(sql` FOR UPDATE`);",
          "export const around = (flag: boolean, text: Text, place: { ts: SQL | string }) => [",
          '  condition(sql`true FOR ${sql.raw("UP")}${sql.raw("DATE")}`),',
          "  condition(sql`${sql.join([sql`x FOR`, sql`y`], sql` UPDATE OF s, `)}`),",
          "  condition(sql`${flag ? sql`--` : sql``} true NOWAIT`),",
          "  condition(sql`${text}`),",
          "  condition(sql`${place.ts}`),",
          "  condition(sql`true ${parts.lock}`),",
          "  condition(sql`${lockish.call(null)}`),",
          "  sql`true` as Guard,",
          "  sql`x FOR UPDATE` as Own,",
          "  [1].map((x) => condition(sql`${x}`)),",
          "];",
          "export const generic = <T extends SQL>(t: T) => condition(sql`${t}`);",
          'export * as kielAgain from "../sessions/index.ts";',
          'const kielLater = await import("../sessions/index.ts");',
          'import { sessionAlias, type Condition as Test } from "../sessions/index.ts";',
          "const alias = sessionAlias;",
          "const lockedPart = sql`FOR UPDATE`;",
          "const helpers = { lock() { return sql`FOR SHARE`; } };",
          "type Loose = SQL & {};",
          'import type { Carried } from "./carried.ts";',
          "export const more = (flag: boolean, loose: Loose, carried: Carried) => [",
          "  condition(sql`EXISTS (SELECT 1 FROM c FOR${undefined} SHARE)`),",
          "  condition(sql`${sql.fromList([sql`FOR UPDATE`])}`),",
          "  condition(sql`true ${lockedPart.if(flag)}`),",
          "  condition(sql`true ${helpers.lock()}`),",
          "  condition(sql`${loose}`),",
          "  condition(sql`${carried}`),",
          "  sql`true` as Test,",
          "  condition(sql`é$tag$ FOR SHARE`),",
          '  condition(sql`"update" = 1 AND ${sql.identifier("x")} = 2`),',
          "];",
        ),
        "packages/db/src/surface/carried.ts": [
          'import type { SQL } from "drizzle-orm";',
          "export type Carried = SQL;",
        ].join("\n"),
      }),
    ).toEqual([
      "packages/db/src/surface/around.ts:5: condition is imported by its own name",
      "packages/db/src/surface/around.ts:6: expression comes only from the sessions domain",
      "packages/db/src/surface/around.ts:8: condition is not passed on from here",
      "packages/db/src/surface/around.ts:9: an export of the whole sessions domain passes its makers on",
      "packages/db/src/surface/around.ts:10: condition is only called, by its own name",
      "packages/db/src/surface/around.ts:11: condition is imported by name, not taken from kiel",
      "packages/db/src/surface/around.ts:12: kiel is used only for its members",
      "packages/db/src/surface/around.ts:19: SQL is written whole, not appended to",
      "packages/db/src/surface/around.ts:21: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/around.ts:22: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/around.ts:23: the condition fragment locks or writes (NOWAIT)",
      "packages/db/src/surface/around.ts:24: text is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/around.ts:25: place is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/around.ts:26: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/around.ts:27: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/around.ts:27: lockish.call is SQL not read here",
      "packages/db/src/surface/around.ts:28: a cast to Guard, Condition by another name; make it with its function",
      "packages/db/src/surface/around.ts:29: the Own made here locks or writes (FOR UPDATE)",
      "packages/db/src/surface/around.ts:30: x is a parameter with no type: give it one that is not SQL",
      "packages/db/src/surface/around.ts:32: t is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/around.ts:33: an export of the whole sessions domain passes its makers on",
      "packages/db/src/surface/around.ts:34: the sessions domain is imported by name, not at run time",
      "packages/db/src/surface/around.ts:36: sessionAlias is only called, by its own name",
      "packages/db/src/surface/around.ts:42: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/around.ts:43: sql.fromList is SQL not read here",
      "packages/db/src/surface/around.ts:44: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/around.ts:45: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/around.ts:46: loose is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/around.ts:47: carried is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/around.ts:48: a cast to Test, Condition by another name; make it with its function",
      "packages/db/src/surface/around.ts:49: the condition fragment locks or writes (FOR SHARE)",
    ]);
  });

  test("SQL taken apart, in a list, a param, an object with getSQL or a loop is read; a brand needs a symbol; a kind passed on by another name is one", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/hidden.ts": fileOf(
          'import type { Kept, Relayed } from "../limits/relay.ts";',
          "declare const own: unique symbol;",
          'type Labelled = SQL & { readonly ["label"]: string };',
          "const { extra } = { extra: sql`EXISTS (SELECT 1 FROM t FOR SHARE)` };",
          "const [first] = [sql`FOR UPDATE`];",
          "const parts = { extra: sql`true` };",
          "parts.extra.append(sql` FOR UPDATE`);",
          "const wrapped = { getSQL: () => sql`FOR UPDATE` };",
          "export const hidden = (labelled: Labelled, relayed: Relayed) => [",
          "  condition(sql`${extra}`),",
          "  condition(sql`${first}`),",
          "  condition(sql`s.id IN ${[sql`1`, sql`2 FOR UPDATE`]}`),",
          "  condition(sql`${sql.param(sql`FOR SHARE`)}`),",
          "  condition(sql`${wrapped}`),",
          "  condition(sql`${labelled}`),",
          "  condition(sql`${relayed}`),",
          '  condition(sql`pg_catalog."pg_try_advisory_xact_lock"(42)`),',
          '  condition(sql`${sql.identifier("pg_advisory_lock")}(1)`),',
          "  condition(sql`E'a' -- note\\n'\\\\'' FROM t FOR SHARE`),",
          "  sql`true` as Kept,",
          "];",
          'import type { Condition as Spare } from "../sessions/index.ts";',
          "export type { Spare };",
          "export const taken = ({ text }: { text: SQL }) => condition(sql`${text}`);",
          "for (const piece of [sql`FOR UPDATE`]) condition(sql`${piece}`);",
          "type Owned = SQL & { readonly [own]: true };",
          "export const owned = (made: Owned) => condition(sql`${made}`);",
        ),
        "packages/db/src/limits/relay.ts": [
          'import type { Plain } from "./plain.ts";',
          'import type { Condition as Guard } from "../sessions/index.ts";',
          "export type { Guard as Kept, Plain as Relayed };",
        ].join("\n"),
        "packages/db/src/limits/plain.ts": [
          'import type { SQL } from "drizzle-orm";',
          "export type Plain = SQL;",
        ].join("\n"),
      }),
    ).toEqual([
      "packages/db/src/surface/hidden.ts:11: SQL is written whole, not appended to",
      "packages/db/src/surface/hidden.ts:14: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/hidden.ts:15: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/hidden.ts:16: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/hidden.ts:17: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/hidden.ts:18: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/hidden.ts:19: labelled is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/hidden.ts:20: relayed is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/hidden.ts:21: the condition fragment locks or writes (pg_try_advisory_xact_lock)",
      "packages/db/src/surface/hidden.ts:22: the condition fragment locks or writes (pg_advisory_lock)",
      "packages/db/src/surface/hidden.ts:23: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/hidden.ts:24: a cast to Kept, Condition by another name; make it with its function",
      "packages/db/src/surface/hidden.ts:27: Spare is not passed on from here",
      "packages/db/src/surface/hidden.ts:28: { text } is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/hidden.ts:29: the condition fragment locks or writes (FOR UPDATE)",
    ]);
  });

  test("a branch with no SQL, a nested default, a package's helper, this in getSQL, an encoder, SQL by another name and a passed-on kind are read", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/branches.ts": fileOf(
          'import { exists } from "drizzle-orm";',
          'import type { SQL as Sql } from "drizzle-orm";',
          'import type { Kept } from "../limits/relay.ts";',
          "const fallback = { filter: sql`FOR UPDATE` };",
          "const options = { group: undefined };",
          "const { group: { filter } = fallback } = options;",
          "const shown = { text: sql`FOR SHARE`, getSQL() { return this.text; } };",
          "const made = () => sql`true`;",
          "made().append(sql` FOR UPDATE`);",
          "export const branches = (flag: boolean, raw: Sql) => [",
          "  condition(sql`${flag ? sql`-- ` : undefined} FOR SHARE`),",
          "  condition(sql`${sql`-- `.if(flag)?.getSQL()} FOR SHARE`),",
          "  condition(sql`${filter}`),",
          "  condition(sql`${exists(sql`(SELECT 1 FROM t FOR SHARE)`)}`),",
          "  condition(sql`${shown}`),",
          "  condition(sql`${sql.param(1, encoder)}`),",
          "  condition(sql`${raw}`),",
          "];",
          "export type { Kept };",
        ),
        "packages/db/src/limits/relay.ts": [
          'import type { Condition as Guard } from "../sessions/index.ts";',
          "export type { Guard as Kept };",
        ].join("\n"),
      }),
    ).toEqual([
      "packages/db/src/surface/branches.ts:13: SQL is written whole, not appended to",
      "packages/db/src/surface/branches.ts:15: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/branches.ts:16: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/branches.ts:17: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/branches.ts:18: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/branches.ts:19: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/branches.ts:20: sql.param with an encoder is SQL not read here",
      "packages/db/src/surface/branches.ts:21: raw is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/branches.ts:23: Kept is not passed on from here",
    ]);
  });

  test("a helper that may return nothing, a query builder and its lock are read; drizzle by namespace fails", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/ends.ts": fileOf(
          'import { exists } from "drizzle-orm";',
          'import * as d from "drizzle-orm";',
          "function prefix(flag: boolean) { if (flag) return sql`-- `; }",
          "export const ends = (flag: boolean) => [",
          "  condition(sql`EXISTS (SELECT 1 FROM t ${prefix(flag)} FOR SHARE\\n)`),",
          '  condition(sql`${exists(db.select().from(t).for("share"))}`),',
          '  condition(sql`${exists(db.select().from(t).for("share").limit(1))}`),',
          '  condition(sql`${exists(db.select().from(a).where(exists(db.select().from(b).for("share"))))}`),',
          '  condition(sql`${exists(db.select().from(a).where(() => exists(db.select().from(b).for("share"))))}`),',
          "  condition(sql`${exists(db.select({ value: sql`(SELECT id FROM b LIMIT 1 FOR SHARE)` }).from(a))}`),",
          "];",
        ),
      }),
    ).toEqual([
      "packages/db/src/surface/ends.ts:6: import sql from drizzle-orm by its name, so the fragment check reads it",
      "packages/db/src/surface/ends.ts:9: the condition fragment locks or writes (FOR SHARE)",
      "packages/db/src/surface/ends.ts:10: a query builder locks (.for)",
      "packages/db/src/surface/ends.ts:11: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/ends.ts:11: a query builder locks (.for)",
      "packages/db/src/surface/ends.ts:12: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/ends.ts:12: a query builder locks (.for)",
      "packages/db/src/surface/ends.ts:13: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/ends.ts:13: a query builder locks (.for)",
      "packages/db/src/surface/ends.ts:14: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/ends.ts:14: the condition fragment locks or writes (FOR SHARE)",
    ]);
  });

  test("a query builder in a fragment fails, whatever is done to it after it is made", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/later.ts": fileOf(
          'import { exists } from "drizzle-orm";',
          "export function held(hold: boolean) {",
          "  const q = db.select({ id: sql`1` }).from(sql`links`);",
          '  if (hold) q.for("share");',
          "  const r = q;",
          '  hold && r.where(sql`x`).for("update");',
          "  return condition(sql`${exists(q)}`);",
          "}",
          "export function chained(hold: boolean) {",
          "  const q = db.select({ id: sql`1` }).from(sql`links`);",
          "  const r = q.where(sql`role = 'primary'`);",
          '  if (hold) r.for("share");',
          "  return condition(sql`${exists(q)}`);",
          "}",
          "export function branched(filter: boolean, hold: boolean) {",
          "  const q = db.select({ id: sql`1` }).from(sql`links`);",
          "  const r = filter ? q.where(sql`x`) : q;",
          '  if (hold) r.for("share");',
          "  return condition(sql`${exists(q)}`);",
          "}",
          "export function inited() {",
          "  const q = db.select({ id: sql`1` }).from(sql`links`);",
          '  const r = q.for("share");',
          "  return condition(sql`${exists(q)}`);",
          "}",
          "export function direct(filter: boolean) {",
          "  const q = db.select({ id: sql`1` }).from(sql`links`);",
          '  (filter ? q.where(sql`x`) : q).for("share");',
          "  return condition(sql`${exists(q)}`);",
          "}",
          "function makeQueries() { return { candidate: db.select({ id: sql`1` }).from(sql`links`) }; }",
          "export function picked(hold: boolean) {",
          "  const { candidate } = makeQueries();",
          '  if (hold) candidate.for("share");',
          "  return condition(sql`${exists(candidate)}`);",
          "}",
          'function configure(builder: unknown) { builder.for("share"); }',
          "export function handed(hold: boolean) {",
          "  const q = db.select({ id: sql`1` }).from(sql`links`);",
          "  if (hold) configure(q);",
          "  return condition(sql`${exists(q)}`);",
          "}",
          "export function plain() {",
          "  const q = db.select({ id: sql`1` }).from(sql`links`);",
          "  q.where(sql`y`);",
          "  return condition(sql`${exists(q)}`);",
          "}",
        ),
      }),
    ).toEqual([
      "packages/db/src/surface/later.ts:7: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/later.ts:14: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/later.ts:20: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/later.ts:26: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/later.ts:31: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/later.ts:35: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/later.ts:43: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/later.ts:48: a method call is no SQL written here (a query builder's, say)",
    ]);
  });

  test("a query builder handed to a helper of this file, or taken as a parameter, fails", () => {
    expect(
      fragmentProblems({
        "packages/db/src/surface/helper.ts": fileOf(
          'import { exists } from "drizzle-orm";',
          'import type { PgSelect } from "drizzle-orm/pg-core";',
          "const hasRows = (q: unknown) => sql`EXISTS ${q}`;",
          "export function viaHelper() {",
          '  const q = db.select().from(sql`links`).for("update").$dynamic();',
          "  return condition(sql`${hasRows(q)}`);",
          "}",
          "export const taking = (q: PgSelect) => condition(sql`${exists(q)}`);",
          'export const bracketed = () => condition(sql`${exists(db["select"]()["from"](sql`links`))}`);',
          "const parens = (value: unknown) => sql`(${value})`;",
          "export const wrapped = condition(sql`EXISTS ${parens(sql`SELECT 1 FROM links FOR UPDATE`)}`);",
          "const wrap = (o: { query: unknown }) => sql`EXISTS (${o.query})`;",
          "export const opted = condition(sql`${wrap({ query: sql`SELECT 1 FROM links FOR UPDATE` })}`);",
          "type Options = { query: unknown };",
          "const wrapAll = (o: Options) => sql`EXISTS (${o.query})`;",
          "export const aliased = condition(sql`${wrapAll({ query: sql`SELECT 1` })}`);",
          "export function swappedFn(hold: boolean) {",
          "  let render = () => sql`SELECT 1 FROM links`;",
          "  if (hold) render = () => sql`SELECT 1 FROM links FOR UPDATE`;",
          "  return condition(sql`EXISTS (${render()})`);",
          "}",
          "interface Base { query: unknown }",
          "interface Extended extends Base { label: string }",
          "const wrapBase = (o: Extended) => sql`EXISTS (${o.query})`;",
          "export const extended = condition(sql`${wrapBase({ query: sql`SELECT 1`, label: 'x' })}`);",
          "async function buildQuery() { return sql`SELECT 1 FROM links FOR UPDATE`; }",
          "interface SqlBase { query: SQL }",
          "interface SqlExtended extends SqlBase { label: string }",
          "const wrapSql = (o: SqlExtended) => sql`EXISTS (${o.query})`;",
          "export const sqlExtended = condition(sql`${wrapSql({ query: sql`SELECT 1`, label: 'x' })}`);",
          "async function plainQuery() { return sql`SELECT 1 FROM links`; }",
          "export async function awaitedPlain() {",
          "  const query = await plainQuery();",
          "  return condition(sql`EXISTS (${query})`);",
          "}",
          "export async function awaited() {",
          "  const query = await buildQuery();",
          "  return condition(sql`EXISTS (${query})`);",
          "}",
          "export function swapped(hold: boolean) {",
          "  let q = sql`SELECT 1 FROM links`;",
          "  if (hold) q = sql`SELECT 1 FROM links FOR UPDATE`;",
          "  return condition(sql`EXISTS (${q})`);",
          "}",
          // Base types read through a namespace import.
          "interface SharedLoose extends shared.LooseBase { label: string }",
          "const wrapSharedLoose = (o: SharedLoose) => sql`EXISTS (${o.query})`;",
          "export const sharedLoose = condition(sql`${wrapSharedLoose({ query: sql`SELECT 1`, label: 'x' })}`);",
          "interface SharedSql extends shared.SqlBase { label: string }",
          "const wrapSharedSql = (o: SharedSql) => sql`EXISTS (${o.query})`;",
          "export const sharedSql = condition(sql`${wrapSharedSql({ query: sql`SELECT 1`, label: 'x' })}`);",
          "const wrapQualified = (o: shared.LooseBase) => sql`EXISTS (${o.query})`;",
          "export const qualified = condition(sql`${wrapQualified({ query: sql`SELECT 1` })}`);",
          'import type * as shared from "./query-options.ts";',
          "const wrapReturned = (q: ReturnType<typeof sql>) => sql`EXISTS (${q})`;",
          "export const returned = condition(sql`${wrapReturned(sql`SELECT 1`)}`);",
          "const defaultPredicate = sql`true`;",
          "const wrapDefault = (predicate: typeof defaultPredicate = defaultPredicate) => sql`(${predicate})`;",
          "export const defaulted = condition(sql`${wrapDefault()}`);",
          "const labels = ['a', 'b'] as const;",
          "const wrapLabel = (label: (typeof labels)[number]) => sql`${label}`;",
          "export const labelled = condition(sql`s.kind = ${wrapLabel('a')}`);",
          "export const sequenced = condition(sql`s.version = nextval('version_seq')`);",
          "export function defaultOptions() {",
          '  const lockQuery = db.select().from(links).for("update");',
          "  const defaults = { query: lockQuery };",
          "  const existsIn = (query: typeof defaults.query = defaults.query) => sql`EXISTS ${query}`;",
          "  return condition(sql`${existsIn()}`);",
          "}",
          "export function pickedDefault() {",
          '  const lockQuery = db.select().from(links).for("update");',
          "  const defaults = { query: lockQuery };",
          "  const { query: pickedQuery } = defaults;",
          "  const existsPicked = (query: typeof pickedQuery = pickedQuery) => sql`EXISTS ${query}`;",
          "  return condition(sql`${existsPicked()}`);",
          "}",
          "const optional: { query: SQL | undefined } = { query: undefined };",
          "const guardOptional = (query: typeof optional.query = optional.query) => sql`EXISTS (${query})`;",
          "export const optionalGuard = condition(sql`${guardOptional()}`);",
          "const looseOptional: { query: unknown } = { query: undefined };",
          "const guardLoose = (query: typeof looseOptional.query) => sql`EXISTS (${query})`;",
          "export const looseGuard = condition(sql`${guardLoose(undefined)}`);",
          "const named = { sql: 'label' } as const;",
          "const wrapNamed = (label: typeof named.sql) => sql`${label}`;",
          "export const namedLabel = condition(sql`s.kind = ${wrapNamed('label')}`);",
          "const pickedOptional: { query: SQL | undefined } = { query: undefined };",
          "const { query: pickedSql } = pickedOptional;",
          "export const pickedGuard = (query: typeof pickedSql = pickedSql) => condition(sql`EXISTS (${query})`);",
          "const pickedLooseOptional: { query: unknown } = { query: undefined };",
          "const { query: pickedLoose } = pickedLooseOptional;",
          "export const pickedLooseGuard = (query: typeof pickedLoose) => condition(sql`EXISTS (${query})`);",
          "export function defaultBuilder() {",
          '  const defaultQuery = db.select().from(links).for("update");',
          "  const existsOr = (query: typeof defaultQuery = defaultQuery) => sql`EXISTS ${query}`;",
          "  return condition(sql`${existsOr()}`);",
          "}",
          "export const quotedSequence = condition(sql`s.version = pg_catalog.\"setval\"('version_seq', 1)`);",
        ),
        "packages/db/src/surface/query-options.ts": [
          'import type { SQL } from "drizzle-orm";',
          "export interface LooseBase { query: unknown }",
          "export interface SqlBase { query: SQL }",
        ].join("\n"),
      }),
    ).toEqual([
      "packages/db/src/surface/helper.ts:7: q is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:9: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/helper.ts:9: a query builder locks (.for)",
      "packages/db/src/surface/helper.ts:12: q is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:13: a method call is no SQL written here (a query builder's, say)",
      "packages/db/src/surface/helper.ts:14: value is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:15: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/helper.ts:16: o is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:19: o is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:24: render is not a const: write it once, with const",
      "packages/db/src/surface/helper.ts:28: o is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:33: o is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:42: the condition fragment locks or writes (FOR UPDATE)",
      "packages/db/src/surface/helper.ts:47: q is not a const: write it once, with const",
      "packages/db/src/surface/helper.ts:50: o is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:53: o is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:55: o is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:58: q is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:61: predicate is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:66: the condition fragment locks or writes (nextval)",
      "packages/db/src/surface/helper.ts:70: query is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:77: query is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:81: query is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:84: query is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:91: query is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:94: query is a parameter that can be anything (unknown, any): give it a type that is not SQL",
      "packages/db/src/surface/helper.ts:97: query is a parameter that can be SQL: take a kind the sessions domain makes",
      "packages/db/src/surface/helper.ts:100: the condition fragment locks or writes (setval)",
    ]);
  });

  test("SQL read through too many branches stops at a limit and says so", () => {
    const levels = Array.from(
      { length: 20 },
      (_, level) => `const a${level + 1} = flag ? a${level} : a${level};`,
    );
    const problems = fragmentProblems({
      "packages/db/src/surface/wide.ts": fileOf(
        "declare const flag: boolean;",
        "const a0 = sql`x`;",
        ...levels,
        "export const wide = condition(sql`${a20}`);",
      ),
    });
    expect(
      problems.some((problem) => problem.includes("more than 20000 steps")),
    ).toBe(true);
  });

  test("the fragment domains' files build every fragment of SQL written there, and none locks or writes", () => {
    const files: Record<string, string> = {};
    // Every file, so a fragment file's imported types are read too.
    // New files not yet added too, as M5 lists them.
    const git = Bun.spawnSync(
      [
        "git",
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "packages/db/src",
      ],
      { cwd: root },
    );
    if (git.exitCode !== 0) throw new Error(git.stderr.toString());
    const listed = git.stdout
      .toString()
      .split("\0")
      .filter((file) => file.endsWith(".ts") && existsSync(join(root, file)));
    for (const file of listed)
      files[file] = readFileSync(join(root, file), "utf8");
    expect(listed.filter(isFragmentFile).length).toBeGreaterThan(50);
    expect(fragmentProblems(files)).toEqual([]);
  }, 60_000);
});
