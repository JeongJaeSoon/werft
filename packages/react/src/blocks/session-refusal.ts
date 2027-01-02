import type { ApiError } from "@werft-ai/client";
import { noteRefusal, reasonCode } from "./note-refusal.ts";
import type { SessionActionProps } from "./session-actions.tsx";
import { useBlockText } from "./text.ts";

// Refusals that read the same on any host; the rest are the host's words.
const SESSION_REFUSALS = [
  "REQUEST_EXPIRED",
  "REQUEST_STALE",
  "TURN_NOT_STARTED",
  "REVISION_CONFLICT",
  "PAUSE_COMMITTING",
  "SESSION_PAUSED",
  "SESSION_RESUMING",
  "SESSION_STOPPED",
  "SESSION_CLOSED",
  "RECOVERY_REQUIRED",
  "CHECKPOINT_UNAVAILABLE",
] as const;

// Somebody decided the request first: how, rather than only that it is over.
const DECIDED = [
  ["already_allowed", "request.alreadyAllowed"],
  ["already_allowed_session", "request.alreadyAllowedSession"],
  ["already_denied", "request.alreadyDenied"],
  ["already_answered", "request.alreadyAnswered"],
] as const;

export function useRefusal(refusal: SessionActionProps["refusal"]) {
  const { t } = useBlockText();
  return (error: ApiError) => {
    const note = noteRefusal(error);
    if (note) return t(`session.refused.note.${note}`);
    if (
      error.code === "FORBIDDEN" &&
      reasonCode(error) === "requester_inactive"
    )
      return t("session.refused.requester_inactive");
    const decided = DECIDED.find(([how]) => how === reasonCode(error));
    if (error.code === "REQUEST_EXPIRED" && decided) return t(decided[1]);
    const code = SESSION_REFUSALS.find((known) => known === error.code);
    if (code) return t(`session.refused.${code}`);
    return refusal?.(error) ?? t("session.command.refused");
  };
}

/**
 * What a refused answer says. Who may give one depends on where the request
 * came up, so a 403 names those people rather than the owner every other 403
 * points to: in a DM the owner may not answer either.
 */
export function useAnswerRefusal(refusal: SessionActionProps["refusal"]) {
  const { t } = useBlockText();
  const refused = useRefusal(refusal);
  return (error: ApiError) =>
    error.code === "FORBIDDEN" &&
    [undefined, "role", "share_view_only"].includes(
      reasonCode(error) as string | undefined,
    )
      ? t("session.answer.notAnswerer")
      : refused(error);
}
