import {
  type Database,
  sayWorkContinued,
  unsayWorkContinued,
} from "@werft-ai/db";
import type { SessionService } from "@werft-ai/platform";
import type { PausedWorkContinuer } from "./chat-slack.ts";

/**
 * What a press of [Continue] does, for a presser already judged in its
 * thread. Its line is to name them before the work goes on, as a pass may
 * draw it again at once.
 */
export const slackPausedWorkContinuer =
  (
    db: Database,
    sessions: Pick<SessionService, "continuePaused">,
  ): PausedWorkContinuer =>
  async (caller, pressed) => {
    const named = await sayWorkContinued(db, pressed);
    let went: Awaited<ReturnType<PausedWorkContinuer>> | undefined;
    try {
      went = await sessions.continuePaused(caller, pressed.sessionId, {
        idempotencyKey: `slack-continue:${crypto.randomUUID()}`,
      });
      return went;
    } finally {
      if (named && went !== "continued") await unsayWorkContinued(db, pressed);
    }
  };
