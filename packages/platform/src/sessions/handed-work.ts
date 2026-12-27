import { SessionServiceError } from "../access-control/index.ts";

/** Said to whoever writes to, or forks, a session that does another agent's work. */
export const handedWorkError = () =>
  new SessionServiceError(
    "UNSUPPORTED_CAPABILITY",
    "Another agent handed this session its work, so only that agent writes to it; ask that agent for more",
    undefined,
    { reason_code: "handed_work" },
  );
