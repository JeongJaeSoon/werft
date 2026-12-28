import type { RegisterPendingRequest } from "@werft-ai/contracts";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { REPLACEMENT, showsHidden } from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";
import { hiddenFields, maskedFieldsMessage } from "../action/index.ts";

const hides = (value: unknown) => showsHidden(JSON.stringify(value));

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
  const masked = hiddenFields(tool, input, (_, value) => hides(value));
  if (masked.length > 0) {
    // Not retried, and its message is what the model is told.
    throw new SessionServiceError(
      "GITHUB_REFUSED",
      maskedFieldsMessage(masked),
    );
  }
  if (hides(input) || JSON.stringify(input).includes(REPLACEMENT)) return sent;
  try {
    return approvalInputHash(tool, input);
  } catch {
    throw new SessionServiceError(
      "BAD_REQUEST",
      "The request's input cannot be identified for an approval",
    );
  }
}
