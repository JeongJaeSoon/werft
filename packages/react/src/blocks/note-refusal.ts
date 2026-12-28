import type { ApiError } from "@werft-ai/client";

// Why the API refused an answer or a [Continue], from
// `error.details.reason_code`, by the code it comes with.
const NOTE_REFUSALS = {
  BAD_REQUEST: ["answer_too_long"],
  REQUEST_STALE: ["source_edited", "writer_unnamed"],
  FORBIDDEN: ["member_approval_only", "code_channel_only", "lasting_choice"],
} as const;

export function reasonCode({ details }: ApiError) {
  return typeof details === "object" &&
    details !== null &&
    "reason_code" in details
    ? details.reason_code
    : undefined;
}

export function noteRefusal(error: ApiError) {
  if (
    error.code !== "BAD_REQUEST" &&
    error.code !== "REQUEST_STALE" &&
    error.code !== "FORBIDDEN"
  ) {
    return undefined;
  }
  const reason = reasonCode(error);
  const known: readonly (typeof NOTE_REFUSALS)[keyof typeof NOTE_REFUSALS][number][] =
    NOTE_REFUSALS[error.code];
  return known.find((one) => one === reason);
}
