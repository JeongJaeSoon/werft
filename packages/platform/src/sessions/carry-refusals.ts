import {
  ADMIN_TERMINATED,
  EXECUTION_REVOKED,
  NOT_FOUND,
  SessionServiceError,
} from "../access-control/index.ts";
import { handedWorkError } from "./handed-work.ts";
import type { CarryRefusal } from "./ports/session-unit-of-work.ts";
import { requesterInactive } from "./session-refusals.ts";

const OWN_WORDS = {
  preview: [
    "FORBIDDEN",
    "A preview session is not carried on; start a session of the agent",
  ],
  private_channel: [
    "FORBIDDEN",
    "A session of a private channel is not carried on elsewhere",
  ],
  nothing_said: [
    "REQUEST_STALE",
    "Nothing was said in the session since it was last started over, so there is nothing to carry on",
  ],
  not_private: [
    "FORBIDDEN",
    "Only a private session is carried on with the team",
  ],
  stays_private: [
    "FORBIDDEN",
    "This session is only its person's: it was started from their one-to-one conversation",
  ],
  no_team: [
    "FORBIDDEN",
    "No team manages the session's agent, so there is no team to carry it on with",
  ],
  not_in_team: [
    "FORBIDDEN",
    "Only someone in the team that manages the agent carries a session on with it",
  ],
} as const;

export function carryRefused(
  reason: CarryRefusal,
  sourceDeleted: () => SessionServiceError,
): SessionServiceError {
  switch (reason) {
    case "not_found":
      return NOT_FOUND();
    case "admin_terminated":
      return ADMIN_TERMINATED();
    case "execution_revoked":
      return EXECUTION_REVOKED();
    case "source_deleted":
      return sourceDeleted();
    case "awaiting_takeover":
      return requesterInactive();
    case "handed_work":
      return handedWorkError();
    default: {
      const [code, message] = OWN_WORDS[reason];
      return new SessionServiceError(code, message, undefined, {
        reason_code: reason,
      });
    }
  }
}
