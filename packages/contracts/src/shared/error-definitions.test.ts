import { describe, expect, test } from "bun:test";
import { AGENT_ONLY_ERROR_DEFINITIONS } from "./agent-error-rows.ts";
import { AGENT_TOOL_ERROR_DEFINITIONS } from "./agent-tool-rows.ts";
import { API_ERROR_CODE_VALUES, type ApiErrorCode } from "./error.ts";
import {
  API_ERROR_DEFINITIONS,
  ERROR_DEFINITIONS,
  type ErrorCategory,
  type ErrorDefinition,
  isErrorCode,
  retryableOf,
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

  // Sending a 409 or a 500 again unchanged is never the answer, so the table
  // may not tell a client to.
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

describe("the codes no API answer has", () => {
  const internal = Object.entries(ERROR_DEFINITIONS).filter(
    ([code]) =>
      !(code in API_ERROR_DEFINITIONS) &&
      !(code in AGENT_ONLY_ERROR_DEFINITIONS) &&
      !(code in AGENT_TOOL_ERROR_DEFINITIONS),
  );

  test("are these, with no status, and none of them is an API code", () => {
    expect(
      internal.map(
        ([code, { category, retryable }]) =>
          `${code} ${category}${retryable ? " retryable" : ""}`,
      ),
    ).toEqual([
      "CHECKPOINT_DAMAGED internal",
      "EXECUTION_BACKEND_FAILED outside retryable",
      "EXECUTION_BACKEND_TIMEOUT outside retryable",
      "EXECUTION_CONFLICT conflict",
      "EXECUTION_UNSUPPORTED invalid_request",
      "EXTENSION_INVALID invalid_request",
      "INCOMPATIBLE_CHECKPOINT conflict",
      "ISOLATION_FAILED internal",
      "KEY_SERVICE_FAILED outside retryable",
      "MASTER_KEY_REFUSED invalid_request",
      "RELEASE_UNIDENTIFIED internal",
      "REMOTE_BASE_REFUSED outside",
      "ROUTINE_TRANSITION_REFUSED conflict",
      "RUNTIME_UNAVAILABLE unavailable",
      "WORKSPACE_STORAGE_FAILED internal",
      "PROVIDER_BUSY outside retryable",
      "PROVIDER_FAILED outside",
      "PROVIDER_INTERRUPTED outside retryable",
      "PROVIDER_REFUSED outside",
      "PROVIDER_UNREACHED outside retryable",
    ]);
    expect(internal.filter(([, { status }]) => status !== null)).toEqual([]);
  });

  test("isErrorCode knows the table's names and no other", () => {
    expect(
      ["PROVIDER_BUSY", "NOT_FOUND", "toString", "ECONNREFUSED", null].map(
        isErrorCode,
      ),
    ).toEqual([true, true, false, false, false]);
  });
});

// What each answer of the API said before the table came to decide it, by the
// code and the reason (its `reason_code`, or the case it is of). A row that
// changes here changes what a client is told.
const RETRYABLE_ANSWERS: readonly [
  ApiErrorCode,
  string | undefined,
  boolean,
][] = [
  ["BACKEND_UNAVAILABLE", undefined, true],
  ["BACKEND_UNAVAILABLE", "address_unresolved", false],
  ["BACKEND_UNAVAILABLE", "console_origin_unset", false],
  ["BACKEND_UNAVAILABLE", "credential_unresolved", true],
  ["BACKEND_UNAVAILABLE", "egress_decided", false],
  ["BACKEND_UNAVAILABLE", "endpoint_unreachable", false],
  ["BACKEND_UNAVAILABLE", "events_url_unset", false],
  ["BACKEND_UNAVAILABLE", "gate_unavailable", true],
  ["BACKEND_UNAVAILABLE", "github_api_base", false],
  ["BACKEND_UNAVAILABLE", "github_code_spent", false],
  ["BACKEND_UNAVAILABLE", "github_refused", false],
  ["BACKEND_UNAVAILABLE", "github_unreachable", true],
  ["BACKEND_UNAVAILABLE", "github_write_not_taken", false],
  ["BACKEND_UNAVAILABLE", "installation_hosts_need_person", false],
  ["BACKEND_UNAVAILABLE", "installation_hosts_pending", true],
  ["BACKEND_UNAVAILABLE", "installation_hosts_unavailable", true],
  ["BACKEND_UNAVAILABLE", "judge_unavailable", false],
  ["BACKEND_UNAVAILABLE", "mcp_failed", false],
  ["BACKEND_UNAVAILABLE", "mcp_route_unserved", false],
  ["BACKEND_UNAVAILABLE", "mcp_unreachable", false],
  ["BACKEND_UNAVAILABLE", "models_not_listed", false],
  ["BACKEND_UNAVAILABLE", "object_store_unset", false],
  ["BACKEND_UNAVAILABLE", "private_deny_unavailable", true],
  ["BACKEND_UNAVAILABLE", "provider_line_first", true],
  ["BACKEND_UNAVAILABLE", "provider_line_second", true],
  ["BACKEND_UNAVAILABLE", "routine_instructions_moved", false],
  ["BACKEND_UNAVAILABLE", "secret_store_off", false],
  ["BACKEND_UNAVAILABLE", "sharing_unconfirmed", true],
  ["BACKEND_UNAVAILABLE", "slack_lookup_unset", false],
  ["BACKEND_UNAVAILABLE", "slack_no_answer", false],
  ["BACKEND_UNAVAILABLE", "slack_rate_limited", true],
  ["BACKEND_UNAVAILABLE", "slack_refused", false],
  ["BACKEND_UNAVAILABLE", "slack_sign_in_unset", false],
  ["BACKEND_UNAVAILABLE", "store_failed", false],
  ["BACKEND_UNAVAILABLE", "unreachable", true],
  ["BACKEND_UNAVAILABLE", "workspace_missing", false],
  ["GITHUB_UNAVAILABLE", "github_app_auth_failed", false],
  ["GITHUB_UNAVAILABLE", "github_unavailable", false],
  ["NOT_FOUND", undefined, false],
  ["NOT_FOUND", "no_session", true],
  ["NOT_FOUND", "waits_for_session", true],
  ["NOT_READY", undefined, true],
  ["NOT_READY", "signing_keys_unavailable", false],
  ["RATE_LIMITED", undefined, true],
  ["REQUEST_TIMEOUT", undefined, true],
];

describe("retryableOf", () => {
  test("says what each answer said before the table decided it", () => {
    expect(
      RETRYABLE_ANSWERS.map(([code, reason]) => [
        code,
        reason,
        retryableOf(code, reason),
      ]),
    ).toEqual([...RETRYABLE_ANSWERS].map((answer) => [...answer]));
  });

  test("every other API code is worth no retry, whatever its reason", () => {
    const listed = new Set(RETRYABLE_ANSWERS.map(([code]) => code));
    expect(
      API_ERROR_CODE_VALUES.filter(
        (code) =>
          !listed.has(code) &&
          (retryableOf(code) || retryableOf(code, "no_session")),
      ),
    ).toEqual([]);
  });

  test("a reason is of its own code, and an unlisted one says nothing", () => {
    expect([
      retryableOf("BAD_REQUEST", "waits_for_session"),
      retryableOf("BACKEND_UNAVAILABLE", "toString"),
      retryableOf("NOT_READY", "secret_store_off"),
    ]).toEqual([false, true, true]);
  });
});
