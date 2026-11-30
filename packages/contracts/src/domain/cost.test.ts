import { expect, test } from "bun:test";

import { costUsdSchema } from "./cost.ts";

test("cost travels as a decimal string, never a float or an exponent", () => {
  expect(costUsdSchema.safeParse("0.41").success).toBe(true);
  expect(costUsdSchema.safeParse("12").success).toBe(true);
  expect(costUsdSchema.safeParse(0.41).success).toBe(false);
  expect(costUsdSchema.safeParse("1e-2").success).toBe(false);
  expect(costUsdSchema.safeParse("-1").success).toBe(false);
  expect(costUsdSchema.safeParse(".5").success).toBe(false);
});
