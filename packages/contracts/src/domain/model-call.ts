import type { ProviderErrorCode } from "../shared/error-definitions.ts";

/** What a model call was made for. */
export const MODEL_CALL_KIND_VALUES = [
  "session",
  "session_title",
  "m1",
  "m2",
  "summary",
  "achievement_judgment",
  "answer_check",
] as const;
export type ModelCallKind = (typeof MODEL_CALL_KIND_VALUES)[number];

/**
 * How a model call ended, as it is stored. Kept finer than what a person is
 * shown, which {@link modelCallResultOf} folds it into:
 *
 * - `succeeded`: the whole answer came.
 * - `busy`: the provider turned the call away for its load.
 * - `error`: the provider answered with any other error status.
 * - `unreached`: no answer came, not even a status.
 * - `broken`: a successful answer began and the provider did not finish it.
 * - `stopped`: a person stopped the turn the call was for.
 * - `cut`: Werft ended the call for a reason of its own.
 * - `unreported`: nothing said how the call ended.
 */
export const MODEL_CALL_END_VALUES = [
  "succeeded",
  "busy",
  "error",
  "unreached",
  "broken",
  "stopped",
  "cut",
  "unreported",
] as const;
export type ModelCallEnd = (typeof MODEL_CALL_END_VALUES)[number];

/** The error a provider named inside an answer it had begun; `other` for a type not listed. */
export const MODEL_CALL_STREAM_ERROR_VALUES = [
  "overloaded_error",
  "rate_limit_error",
  "api_error",
  "timeout_error",
  "authentication_error",
  "permission_error",
  "billing_error",
  "invalid_request_error",
  "not_found_error",
  "request_too_large",
  "other",
] as const;
export type ModelCallStreamError =
  (typeof MODEL_CALL_STREAM_ERROR_VALUES)[number];

export type ModelCallOutcome =
  | "succeeded"
  | "failed"
  | "interrupted"
  | "stopped"
  | "unknown";
export type ModelCallFailureReason =
  | "busy"
  | "refused"
  | "model_error"
  | "interrupted";

/** A result as a person filters by it: the reason of a failure, or else the outcome. */
export const MODEL_CALL_RESULT_VALUES = [
  "succeeded",
  "busy",
  "refused",
  "model_error",
  "interrupted",
  "stopped",
  "unknown",
] as const satisfies readonly (ModelCallOutcome | ModelCallFailureReason)[];
export type ModelCallResult = (typeof MODEL_CALL_RESULT_VALUES)[number];

/** What an `error` answers when it is the connection's key or its permissions. */
export const MODEL_CALL_REFUSED_STATUSES: readonly number[] = [401, 403];

/** What the error a provider named says of the call; `other` says nothing. */
const STREAM_ERROR_CODES: Readonly<
  Record<Exclude<ModelCallStreamError, "other">, ProviderErrorCode>
> = {
  overloaded_error: "PROVIDER_BUSY",
  rate_limit_error: "PROVIDER_BUSY",
  authentication_error: "PROVIDER_REFUSED",
  permission_error: "PROVIDER_REFUSED",
  billing_error: "PROVIDER_REFUSED",
  timeout_error: "PROVIDER_INTERRUPTED",
  api_error: "PROVIDER_FAILED",
  invalid_request_error: "PROVIDER_FAILED",
  not_found_error: "PROVIDER_FAILED",
  request_too_large: "PROVIDER_FAILED",
};

/**
 * The code of a call that ended without its answer: the error the provider
 * named comes before how the call ended. Null when the provider is not what
 * ended it, nothing said how it ended, or a newer build stored an end this
 * one does not know.
 */
export function providerErrorCodeOf(call: {
  end: ModelCallEnd;
  httpStatus: number | null;
  streamError: ModelCallStreamError | null;
}): ProviderErrorCode | null {
  const named =
    call.streamError === null || call.streamError === "other"
      ? undefined
      : STREAM_ERROR_CODES[call.streamError];
  switch (call.end) {
    case "busy":
      return named ?? "PROVIDER_BUSY";
    case "error":
      return (
        named ??
        // Payment wanted is the connection's to settle, as its key is.
        (call.httpStatus === 402 ||
        (call.httpStatus !== null &&
          MODEL_CALL_REFUSED_STATUSES.includes(call.httpStatus))
          ? "PROVIDER_REFUSED"
          : "PROVIDER_FAILED")
      );
    case "unreached":
      return named ?? "PROVIDER_UNREACHED";
    case "broken":
      return named ?? "PROVIDER_INTERRUPTED";
    default:
      return null;
  }
}

/**
 * The result a person is shown for a stored call, and why when the model or
 * its connection is at fault. Only `failed` and `interrupted` count as the
 * model's failures.
 */
export function modelCallResultOf(call: {
  end: ModelCallEnd;
  httpStatus: number | null;
}): { outcome: ModelCallOutcome; reason: ModelCallFailureReason | null } {
  switch (call.end) {
    case "succeeded":
    case "stopped":
      return { outcome: call.end, reason: null };
    case "busy":
      return { outcome: "failed", reason: "busy" };
    case "error":
      return {
        outcome: "failed",
        reason:
          call.httpStatus !== null &&
          MODEL_CALL_REFUSED_STATUSES.includes(call.httpStatus)
            ? "refused"
            : "model_error",
      };
    case "unreached":
      return { outcome: "failed", reason: "model_error" };
    case "broken":
      return { outcome: "interrupted", reason: "interrupted" };
    case "cut":
    case "unreported":
      return { outcome: "unknown", reason: null };
  }
}
