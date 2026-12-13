import { expect, test } from "bun:test";
import { AppError } from "./app-error.ts";

class StoreGoneError extends AppError {
  constructor(cause: unknown) {
    super("unavailable", "the store is gone", { cause });
  }
}

test("a subclass is named after itself and keeps its kind and cause", () => {
  const cause = new TypeError("socket closed");
  const error = new StoreGoneError(cause);
  expect(error).toBeInstanceOf(Error);
  expect(error.name).toBe("StoreGoneError");
  expect(error.category).toBe("unavailable");
  expect(error.cause).toBe(cause);
  expect(String(error)).toBe("StoreGoneError: the store is gone");
});

test("the base alone is named AppError and has no cause", () => {
  const error = new AppError("internal", "broken");
  expect(error.name).toBe("AppError");
  expect("cause" in error).toBe(false);
});
