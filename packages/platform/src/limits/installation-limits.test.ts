import { describe, expect, test } from "bun:test";
import {
  budgetExceeded,
  InstallationConfigError,
  installationLimitProblems,
  installationLimitsFromEnv,
} from "./installation-limits.ts";

const complete = { EXECUTION_SLOT_LIMIT: "10" };

describe("installationLimitsFromEnv", () => {
  test("reads every limit", () => {
    expect(installationLimitsFromEnv(complete)).toEqual({
      executionSeats: { seats: 10, basis: "configured" },
    });
  });

  test("takes the operator's slot count as theirs", () => {
    expect(installationLimitsFromEnv({ EXECUTION_SLOT_LIMIT: "3" })).toEqual({
      executionSeats: { seats: 3, basis: "configured" },
    });
  });

  test("no longer reads the limits the console keeps", () => {
    expect(
      installationLimitProblems({
        ...complete,
        QUEUED_INPUT_LIMIT_PER_SESSION: "0",
        STORAGE_LIMIT_BYTES: "0",
        SESSION_COST_LIMIT_USD: "abc",
        SESSION_TOKEN_LIMIT: "-1",
        MAX_TURN_SECONDS: "0",
        PROVIDER_MAX_RETRIES: "11",
      }),
    ).toEqual([]);
  });

  test("an unset slot count is the default 10", () => {
    expect(installationLimitsFromEnv({})).toEqual({
      executionSeats: { seats: 10, basis: "default" },
    });
  });

  test("an empty slot count is refused, not taken as unset", () => {
    let thrown: unknown;
    try {
      installationLimitsFromEnv({ EXECUTION_SLOT_LIMIT: "" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(InstallationConfigError);
    expect((thrown as InstallationConfigError).problems).toEqual([
      "EXECUTION_SLOT_LIMIT must be an integer from 0 to 10000",
    ]);
  });

  test("rejects values outside each limit's range", () => {
    const rejected: Record<string, string[]> = {
      EXECUTION_SLOT_LIMIT: ["-1", "1.5", "10001", "ten"],
    };
    for (const [name, values] of Object.entries(rejected)) {
      for (const value of values) {
        const problems = installationLimitProblems({
          ...complete,
          [name]: value,
        });
        expect(problems, `${name}=${value}`).toHaveLength(1);
        expect(problems[0], `${name}=${value}`).toStartWith(name);
      }
    }
  });

  test("accepts a zero slot limit", () => {
    expect(
      installationLimitsFromEnv({ ...complete, EXECUTION_SLOT_LIMIT: "0" }),
    ).toEqual({ executionSeats: { seats: 0, basis: "configured" } });
  });
});

test("the budget is spent once the cost reaches the limit", () => {
  const budget = { costUsd: 25, tokens: null };
  const spend = (costUsd: number) => ({ costUsd, providerTokens: 10 ** 12 });
  expect(budgetExceeded(spend(24.999999), budget)).toBe(false);
  expect(budgetExceeded(spend(25), budget)).toBe(true);
  expect(budgetExceeded(spend(30), budget)).toBe(true);
});

test("the budget is spent once the tokens reach the limit, whatever they cost", () => {
  const budget = { costUsd: 25, tokens: 1000 };
  const spend = (providerTokens: number) => ({ costUsd: 0, providerTokens });
  expect(budgetExceeded(spend(999), budget)).toBe(false);
  expect(budgetExceeded(spend(1000), budget)).toBe(true);
  expect(budgetExceeded({ costUsd: 25, providerTokens: 0 }, budget)).toBe(true);
});
