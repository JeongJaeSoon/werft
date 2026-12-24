import { expect, test } from "bun:test";
import { slotOnWire } from "./slot-wire.ts";

test("a worker is told to go when its attempt drains or the budget is spent, and only then why", async () => {
  const told = (result: Parameters<typeof slotOnWire>[0]) =>
    slotOnWire(result, "session", undefined);
  expect(await told({ input: null })).toEqual({});
  expect(await told({ input: null, draining: true })).toEqual({
    draining: true,
  });
  expect(await told({ input: null, blocked: "BUDGET_EXCEEDED" })).toEqual({
    draining: true,
    reason: "BUDGET_EXCEEDED",
  });
});
