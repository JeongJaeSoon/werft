import { expect, test } from "bun:test";
import { agentError } from "@werft-ai/contracts/agent-error";
import { AppError, CodedError, OutsideError, UsageError } from "./app-error.ts";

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

test("an outside failure says where it came from and is of the outside kind", () => {
  const cause = new TypeError("socket closed");
  const error = new OutsideError("git", "git fetch failed (exit 128)", {
    cause,
  });
  expect(error).toBeInstanceOf(AppError);
  expect(error.name).toBe("OutsideError");
  expect(error.category).toBe("outside");
  expect(error.source).toBe("git");
  expect(error.message).toBe("git fetch failed (exit 128)");
  expect(error.cause).toBe(cause);
});

test("a coded error has the type an agent is told with its code, and none where no agent meets it", () => {
  expect(agentError("GITHUB_UNAVAILABLE").type).toBe("service_no_answer");
  expect(new CodedError("GITHUB_UNAVAILABLE", "no answer").type).toBe(
    "service_no_answer",
  );
  expect("type" in new CodedError("ACCOUNT_DISABLED", "disabled")).toBe(false);
});

test("a command line that does not read is a usage error of the invalid request kind", () => {
  const error = new UsageError("--agent must be a UUID\nusage: x");
  expect(error).toBeInstanceOf(AppError);
  expect([error.name, error.category, error.message]).toEqual([
    "UsageError",
    "invalid_request",
    "--agent must be a UUID\nusage: x",
  ]);
});
