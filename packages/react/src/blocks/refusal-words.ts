import type { ApiError } from "@werft-ai/client";
import { noteRefusal, reasonCode } from "./note-refusal.ts";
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

export function useRefusal(refusal: ((error: ApiError) => string) | undefined) {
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
