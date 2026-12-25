import { expect, test } from "bun:test";
import { outboxStoreDown } from "./outbox-store-down.ts";

/** A driver's error as drizzle hands it on. */
const wrapped = (message: string, code?: string) =>
  new Error("Failed query", {
    cause: Object.assign(
      new Error(message),
      code === undefined ? {} : { code },
    ),
  });

test("a database away for every row is told from one row's own error", () => {
  for (const down of [
    wrapped("Connection terminated unexpectedly"),
    wrapped("read", "ECONNRESET"),
    wrapped("terminating connection", "57P01"),
    wrapped("too many clients", "53300"),
    wrapped("disk full", "53100"),
    wrapped("could not read block", "58030"),
    wrapped("read-only transaction", "25006"),
  ]) {
    expect(outboxStoreDown(down)).toBe(true);
  }
  for (const own of [
    wrapped("violates check constraint", "23514"),
    wrapped("statement timeout", "57014"),
    wrapped("deadlock detected", "40P01"),
    wrapped("invalid input syntax", "22P02"),
    new TypeError("undefined is not an object"),
    null,
  ]) {
    expect(outboxStoreDown(own)).toBe(false);
  }
});
