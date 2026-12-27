import { expect, test } from "bun:test";
import {
  MODEL_CALL_END_VALUES,
  MODEL_CALL_STREAM_ERROR_VALUES,
  type ModelCallEnd,
  modelCallResultOf,
  providerErrorCodeOf,
} from "./model-call.ts";

test("each stored end has one provider code, or none when the provider did not end it", () => {
  const codes = Object.fromEntries(
    MODEL_CALL_END_VALUES.map((end) => [
      end,
      providerErrorCodeOf({ end, httpStatus: null, streamError: null }),
    ]),
  );
  expect(codes).toEqual({
    succeeded: null,
    busy: "PROVIDER_BUSY",
    error: "PROVIDER_FAILED",
    unreached: "PROVIDER_UNREACHED",
    broken: "PROVIDER_INTERRUPTED",
    stopped: null,
    cut: null,
    unreported: null,
  });
});

test("the error a provider named comes before how the call ended", () => {
  const named = (end: ModelCallEnd) =>
    MODEL_CALL_STREAM_ERROR_VALUES.map(
      (streamError) =>
        [
          streamError,
          providerErrorCodeOf({ end, httpStatus: 200, streamError }),
        ] as [string, string | null],
    );
  const codes = [
    ["overloaded_error", "PROVIDER_BUSY"],
    ["rate_limit_error", "PROVIDER_BUSY"],
    ["api_error", "PROVIDER_FAILED"],
    ["timeout_error", "PROVIDER_INTERRUPTED"],
    ["authentication_error", "PROVIDER_REFUSED"],
    ["permission_error", "PROVIDER_REFUSED"],
    ["billing_error", "PROVIDER_REFUSED"],
    ["invalid_request_error", "PROVIDER_FAILED"],
    ["not_found_error", "PROVIDER_FAILED"],
    ["request_too_large", "PROVIDER_FAILED"],
  ] satisfies ReturnType<typeof named>;
  expect(named("broken")).toEqual([
    ...codes,
    ["other", "PROVIDER_INTERRUPTED"],
  ]);
  expect(named("unreached")).toEqual([
    ...codes,
    ["other", "PROVIDER_UNREACHED"],
  ]);
  expect(named("cut").filter(([, code]) => code !== null)).toEqual([]);
});

test.each([
  [401, "PROVIDER_REFUSED"],
  [402, "PROVIDER_REFUSED"],
  [403, "PROVIDER_REFUSED"],
  [400, "PROVIDER_FAILED"],
  [500, "PROVIDER_FAILED"],
] as const)("an error answer of status %d is %s", (httpStatus, code) => {
  expect(
    providerErrorCodeOf({ end: "error", httpStatus, streamError: null }),
  ).toBe(code);
});

test("an end a newer build stored has no code", () => {
  expect(
    providerErrorCodeOf({
      end: "evicted" as ModelCallEnd,
      httpStatus: 529,
      streamError: "overloaded_error",
    }),
  ).toBeNull();
});

test("every stored end is shown as one of five results, and a failure with one of four reasons", () => {
  const shown = Object.fromEntries(
    MODEL_CALL_END_VALUES.map((end) => {
      const { outcome, reason } = modelCallResultOf({ end, httpStatus: null });
      return [end, [outcome, reason]];
    }),
  );
  expect(shown).toEqual({
    succeeded: ["succeeded", null],
    busy: ["failed", "busy"],
    error: ["failed", "model_error"],
    unreached: ["failed", "model_error"],
    broken: ["interrupted", "interrupted"],
    stopped: ["stopped", null],
    cut: ["unknown", null],
    unreported: ["unknown", null],
  });
});

test.each([
  [400, "model_error"],
  [401, "refused"],
  [403, "refused"],
  [404, "model_error"],
  [413, "model_error"],
  [500, "model_error"],
  [503, "model_error"],
] as const)("an error answer of status %d is %s", (httpStatus, reason) => {
  expect(modelCallResultOf({ end: "error", httpStatus })).toEqual({
    outcome: "failed",
    reason,
  });
});
