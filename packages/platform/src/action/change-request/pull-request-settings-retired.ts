import type { Caller } from "../../access-control/index.ts";
import { SessionServiceError } from "../../access-control/index.ts";

/**
 * What both retired writes of pull request settings answer, whatever their
 * body, until the routes are removed. They stay console-only.
 */
export function refuseRetiredPullRequestSettings(caller: Caller): never {
  if (
    caller.subject.surface.kind !== "web" ||
    caller.subject.principal?.kind !== "user"
  ) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Pull request settings were saved from a signed-in console session, not with an API key",
      undefined,
      { reason_code: "web_session_required" },
    );
  }
  throw new SessionServiceError(
    "ENDPOINT_RETIRED",
    "Pull request settings are retired: pull requests use the repository's template, else the platform's, and always link the session",
    undefined,
    { reason_code: "pull_request_settings_retired" },
  );
}
