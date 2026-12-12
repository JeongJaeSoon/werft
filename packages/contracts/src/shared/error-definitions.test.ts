import { describe, expect, test } from "bun:test";
import { API_ERROR_CODE_VALUES } from "./error.ts";
import {
  API_ERROR_DEFINITIONS,
  type ErrorCategory,
  type ErrorDefinition,
} from "./error-definitions.ts";

const rows = Object.entries(API_ERROR_DEFINITIONS) as [
  string,
  ErrorDefinition,
][];

// The statuses each category groups. A code that is no HTTP answer has none.
const STATUSES_OF: Record<ErrorCategory, readonly number[]> = {
  invalid_request: [400, 413, 422],
  unauthenticated: [401],
  forbidden: [403],
  not_found: [404, 410],
  conflict: [409, 412, 428],
  limited: [429],
  unavailable: [503, 408],
  outside: [502],
  internal: [500],
};

describe("the API error code table", () => {
  test("has one row for every code and no other", () => {
    expect(rows.map(([code]) => code).sort()).toEqual(
      [...API_ERROR_CODE_VALUES].sort(),
    );
  });

  // The SDK never retries a 409 or a 500 whatever the body says, so the
  // table may not tell another client to.
  test("a code answered 409 or 500 is not retryable by default", () => {
    expect(
      rows
        .filter(
          ([, { status, retryable }]) =>
            (status === 409 || status === 500) && retryable,
        )
        .map(([code]) => code),
    ).toEqual([]);
  });

  test("each code's status is one its category groups", () => {
    expect(
      rows
        .filter(
          ([, { category, status }]) =>
            status !== null && !STATUSES_OF[category].includes(status),
        )
        .map(([code, { category, status }]) => `${code} ${category} ${status}`),
    ).toEqual([]);
  });
});
