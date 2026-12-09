import type { AuthorizationSubject } from "@werft-ai/contracts";
import type { Caller } from "./policy.ts";
import { SessionServiceError } from "./service-errors.ts";

type ConsoleUser = Extract<
  NonNullable<AuthorizationSubject["principal"]>,
  { kind: "user" }
>;

/**
 * The person behind a signed-in console session, or null for anything else
 * (an API key, Slack, the API surface). What only the console changes asks
 * this besides the policy's own decision.
 */
export function consoleUserOf(caller: Caller): ConsoleUser | null {
  const principal = caller.subject.principal;
  return caller.subject.surface.kind === "web" && principal?.kind === "user"
    ? principal
    : null;
}

/** The refusal of a change made only from a signed-in console session. */
export function consoleSessionRequired(message: string): SessionServiceError {
  return new SessionServiceError("FORBIDDEN", message, undefined, {
    reason_code: "web_session_required",
  });
}
