import { expect, test } from "bun:test";
import { MODEL_CALL_END_VALUES, modelCallResultOf } from "./model-call.ts";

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
