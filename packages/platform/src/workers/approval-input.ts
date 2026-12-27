import type { RegisterPendingRequest } from "@werft-ai/contracts";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { REDACTED, REPLACEMENT } from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";
import { hiddenFields, maskedFieldsMessage } from "../action/index.ts";

const holds = (value: unknown, mark: string) =>
  JSON.stringify(value).includes(mark);

/**
 * The digest a request is stored and answered under. A permission's is taken
 * here over the tool and input people are shown. Where that input has a
 * masked value, or a character storage replaced, only the worker can tell the
 * call's own digest, and a question registers no input: both keep the one
 * sent. A card that cannot show what a GitHub call does is refused, with
 * nobody asked.
 */
export function registeredInputHash({
  input_hash: sent,
  request,
}: Pick<RegisterPendingRequest, "input_hash" | "request">): string {
  if (request.kind !== "permission") return sent;
  const { tool, input } = request;
  const masked = hiddenFields(tool, input, (_, value) =>
    holds(value, REDACTED),
  );
  if (masked.length > 0) {
    // Not retried, and its message is what the model is told.
    throw new SessionServiceError(
      "GITHUB_REFUSED",
      maskedFieldsMessage(masked),
    );
  }
  if (holds(input, REDACTED) || holds(input, REPLACEMENT)) return sent;
  try {
    return approvalInputHash(tool, input);
  } catch {
    throw new SessionServiceError(
      "BAD_REQUEST",
      "The request's input cannot be identified for an approval",
    );
  }
}
