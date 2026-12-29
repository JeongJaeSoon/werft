import { randomUUID } from "node:crypto";
import type { WaitId } from "@werft-ai/contracts";
import type {
  FollowedPullRequest,
  WaitArmStore,
  WaitCall,
} from "./ports/wait-arm-store.ts";
import { WAIT_READ_EVERY_MS } from "./wait-github-read.ts";
import { WAITS } from "./wait-pass.ts";

/**
 * Has a session go on with the reviews of a pull request it just opened. The
 * pull request is open either way, so a failure here is logged and no more.
 */
export function createFollowReviews(deps: {
  store: Pick<WaitArmStore, "followReviews">;
  logger: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
  waits?: typeof WAITS;
}) {
  return async (
    call: WaitCall,
    pullRequest: FollowedPullRequest,
  ): Promise<void> => {
    if ((deps.waits ?? WAITS) === "off") return;
    try {
      await deps.store.followReviews(call, {
        ...pullRequest,
        id: randomUUID() as WaitId,
        againInMs: WAIT_READ_EVERY_MS.pr_review,
      });
    } catch (error) {
      deps.logger.warn("Reviews of a pull request are not followed", {
        session_id: call.sessionId,
        error: String(error),
      });
    }
  };
}
