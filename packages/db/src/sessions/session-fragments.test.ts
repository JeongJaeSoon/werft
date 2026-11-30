import { describe, expect, test } from "bun:test";
import { Param, SQL, StringChunk, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  type Columns,
  type Condition,
  columns,
  condition,
  type Expression,
  expression,
  type Join,
  joinOn,
  missing,
  type Order,
  orderBy,
  type SessionAlias,
  type SourcesColumn,
  sessionAlias,
  sourcesColumn,
  sqlPieces,
} from "./session-fragments.ts";
import { turnSince } from "./session-parent-commands.ts";
import { inputTurnOfSession, turnsHoldPlace } from "./turn-source-commands.ts";

// Every kind is told from every other, and plain SQL from each: a pair that
// is taken for the other names itself here and fails to compile below.
type Kinds = {
  Condition: Condition;
  Join: Join;
  Columns: Columns;
  Order: Order;
  Expression: Expression;
  SessionAlias: SessionAlias;
  SourcesColumn: SourcesColumn;
};
type Taken =
  | {
      [A in keyof Kinds]: {
        [B in Exclude<keyof Kinds, A>]: [Kinds[A]] extends [Kinds[B]]
          ? `${A} as ${B}`
          : never;
      }[Exclude<keyof Kinds, A>];
    }[keyof Kinds]
  | {
      [B in keyof Kinds]: [SQL] extends [Kinds[B]] ? `SQL as ${B}` : never;
    }[keyof Kinds];

describe("session fragments", () => {
  test("a kind is never taken for another, nor plain SQL for any", () => {
    const taken: [Taken] extends [never] ? "none" : Taken = "none";
    expect(taken).toBe("none");
    const fragments: [Condition, Join, Columns, Order] = [
      condition(sql`true`),
      joinOn(sql`JOIN turns t ON t.session_id = s.id`),
      columns(sql`s.id`),
      orderBy(sql`ORDER BY s.id`),
    ];
    // @ts-expect-error a condition is no join
    const join: Join = condition(sql`true`);
    // @ts-expect-error a join is no condition
    const guard: Condition = joinOn(sql`JOIN turns t ON true`);
    // @ts-expect-error an order is no columns
    const selected: Columns = orderBy(sql`ORDER BY s.id`);
    // @ts-expect-error columns are no order
    const order: Order = columns(sql`s.id`);
    // @ts-expect-error plain SQL is no kind at all
    const plain: Condition = sql`true`;
    // @ts-expect-error plain SQL is no expression
    const value: Expression = sql`s.id`;
    // @ts-expect-error an expression is no condition
    const test: Condition = expression(sql`s.id`);
    // An alias or a column is one this domain lists, never SQL a caller wrote.
    const alias: SessionAlias = sessionAlias("s");
    const column: SourcesColumn = sourcesColumn("turns.sources");
    // @ts-expect-error a caller's SQL is no alias
    const written: SessionAlias = sql.raw("s");
    // A name this domain does not list neither compiles nor runs.
    // @ts-expect-error a name this domain does not list
    const other = (): SourcesColumn => sourcesColumn("t.anything");
    expect(other).toThrow(TypeError);
    expect([alias, column, written]).toHaveLength(3);
    expect([join, guard, selected, order, plain, value, test]).toHaveLength(7);
    // A command's column or value is an expression, never SQL a caller wrote.
    const commands = [
      // @ts-expect-error plain SQL is no expression
      () => turnSince(sql`sl.session_id`, expression(sql`sl.created_at`)),
      () =>
        turnsHoldPlace(
          () => condition(sql`true`),
          // @ts-expect-error plain SQL is no expression
          sql`ws.id`,
        ),
      () =>
        inputTurnOfSession({
          turnId: expression(sql`i.turn_id`),
          // @ts-expect-error plain SQL is no expression
          workspaceId: sql`i.workspace_id`,
          sessionId: undefined as never,
        }),
    ];
    expect(commands).toHaveLength(3);
    expect(fragments).toHaveLength(4);
  });

  test("a fragment with empty text is missing, as none given is", () => {
    expect(missing(undefined)).toBe(true);
    for (const empty of [sql``, sql.empty(), sql.raw(""), sql` ${sql``} `]) {
      expect(missing(joinOn(empty))).toBe(true);
    }
    expect(missing(joinOn(sql`JOIN turns t ON true`))).toBe(false);
    expect(missing(condition(sql`${false}`))).toBe(false);
  });

  test("a fragment of comments only is missing; a quoted dash or slash is text", () => {
    for (const comments of [
      sql`-- none`,
      sql` /* a /* nested */ comment */ -- and a line`,
      sql`/* unclosed`,
    ])
      expect(missing(joinOn(comments))).toBe(true);
    for (const text of [
      sql`'-- a literal'`,
      sql`"a--column"`,
      sql`$tag$ /* a body */ $tag$`,
      sql`E'\\' -- still the literal'`,
      sql`/* a */ s.id`,
    ])
      expect(missing(columns(text))).toBe(false);
    expect(
      sqlPieces("a /* b /* c */ d */ 'e''f' \"g\" $$h$$ E'i\\'j' -- k\nl").map(
        (piece) => [piece.kind, piece.text],
      ),
    ).toEqual([
      ["code", "a "],
      ["comment", "/* b /* c */ d */"],
      ["code", " "],
      ["literal", "'e''f'"],
      ["code", " "],
      ["identifier", '"g"'],
      ["code", " "],
      ["literal", "$$h$$"],
      ["code", " "],
      ["literal", "E'i\\'j'"],
      ["code", " "],
      ["comment", "-- k"],
      ["code", "\nl"],
    ]);
  });

  test("a fragment owns its text: it cannot grow once made, and the caller's growing does not reach it", () => {
    const text = (made: SQL) => new PgDialect().sqlToQuery(made);
    const nested = sql`s.id = ${1}`;
    const parts = [sql`a`, sql`b`];
    const made = condition(
      sql`${nested} AND ${sql.join(parts, sql`, `)} AND ${parts}`,
    );
    const before = text(made);
    expect(() => made.append(sql` FOR UPDATE`)).toThrow(TypeError);
    const strings = made.queryChunks.filter(
      (chunk): chunk is StringChunk => chunk instanceof StringChunk,
    );
    expect(strings.length).toBeGreaterThan(0);
    for (const chunk of strings) {
      expect(() => (chunk.value as string[]).push(" FOR UPDATE")).toThrow(
        TypeError,
      );
      expect(() => {
        (chunk as { value: string[] }).value = [" FOR UPDATE"];
      }).toThrow(TypeError);
    }
    // The caller's own SQL and lists still grow, but the fragment is a copy.
    nested.append(sql` FOR UPDATE`);
    parts.push(sql` FOR SHARE`);
    (parts[0] as SQL).append(sql` NOWAIT`);
    expect(text(made)).toEqual(before);
    // How it renders is frozen too: no inlining, no other decoder.
    const valued = condition(sql`s.id = ${1}`);
    const rendered = text(valued);
    expect(rendered).toMatchObject({ sql: "s.id = $1", params: [1] });
    expect(() => valued.inlineParams()).toThrow(TypeError);
    expect(() => valued.mapWith(Number)).toThrow(TypeError);
    expect(text(valued)).toEqual(rendered);
    // The caller's decoder and inlining, set before it is made, are kept.
    const decoder = { mapFromDriverValue: (value: unknown) => String(value) };
    expect(Reflect.get(columns(sql`s.id`.mapWith(decoder)), "decoder")).toBe(
      decoder,
    );
    expect(Reflect.get(columns(sql`s.id`), "decoder")).toBe(
      Reflect.get(sql`s.id`, "decoder"),
    );
    expect(text(condition(sql`s.id = ${1}`.inlineParams()))).toEqual({
      sql: "s.id = 1",
      params: [],
    });
    // A param of SQL renders that SQL: it is copied too.
    const inner = sql`s.id = 1`;
    const viaParam = condition(sql`${sql.param(inner)}`);
    const paramBefore = text(viaParam);
    inner.append(sql` FOR UPDATE`);
    expect(text(viaParam)).toEqual(paramBefore);
    // The copied param is frozen, down to its SQL.
    const copied = viaParam.queryChunks.find(
      (chunk): chunk is Param => chunk instanceof Param,
    );
    expect(copied?.value).toBeInstanceOf(SQL);
    expect(() => {
      (copied as { value: unknown }).value = sql`x`;
    }).toThrow(TypeError);
    expect(() => (copied?.value as SQL).append(sql` FOR UPDATE`)).toThrow(
      TypeError,
    );
    expect(text(viaParam)).toEqual(paramBefore);
    expect(() => sessionAlias("s").append(sql` FOR UPDATE`)).toThrow(TypeError);
    expect(sessionAlias("s")).not.toBe(sessionAlias("s"));
    expect(sourcesColumn("st.sources")).not.toBe(sourcesColumn("st.sources"));
  });

  test("the pieces end where PostgreSQL ends them", () => {
    const kinds = (text: string) =>
      sqlPieces(text).map((piece) => [piece.kind, piece.text]);
    // A carriage return ends a line comment.
    expect(missing(condition(sql.raw("-- why\rtrue")))).toBe(false);
    // A no-break space is an identifier's letter, not white space.
    expect(missing(columns(sql.raw(String.fromCodePoint(160))))).toBe(false);
    // A dollar after a letter past ASCII goes on the identifier.
    expect(kinds("é$tag$ FOR SHARE")).toEqual([["code", "é$tag$ FOR SHARE"]]);
    // An E'' string goes on, escapes and all, in a quote on the next line.
    expect(kinds("E'a'\n'\\' FOR SHARE --' x")).toEqual([
      ["literal", "E'a'\n'\\' FOR SHARE --'"],
      ["code", " x"],
    ]);
    // A line comment between the quotes is white space there too.
    expect(kinds("E'a' -- note\n'\\'' FROM t FOR SHARE")).toEqual([
      ["literal", "E'a' -- note\n'\\''"],
      ["code", " FROM t FOR SHARE"],
    ]);
    // A long line of dashes and no quote after it ends the string at once.
    const dashes = "-".repeat(4000);
    expect(kinds(`E'a' ${dashes}\nx`)).toEqual([
      ["literal", "E'a'"],
      ["code", " "],
      ["comment", dashes],
      ["code", "\nx"],
    ]);
    // A quote in that comment is the comment's.
    expect(kinds("E'a'\n-- it's\nx")).toEqual([
      ["literal", "E'a'"],
      ["code", "\n"],
      ["comment", "-- it's"],
      ["code", "\nx"],
    ]);
    // A plain one does not take backslash escapes.
    expect(kinds("'a\\' FOR SHARE")).toEqual([
      ["literal", "'a\\'"],
      ["code", " FOR SHARE"],
    ]);
  });
});
