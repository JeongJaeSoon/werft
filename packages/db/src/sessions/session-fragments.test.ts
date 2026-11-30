import { describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import {
  type Columns,
  type Condition,
  columns,
  condition,
  type Join,
  joinOn,
  missing,
  type Order,
  orderBy,
} from "./session-fragments.ts";

describe("session fragments", () => {
  test("a kind is never taken for another, nor plain SQL for any", () => {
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
    expect([join, guard, selected, order, plain]).toHaveLength(5);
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
});
