import {
  type AskedAuthor,
  type AuthorStanding,
  messageOf,
  type WaitAuthorStore,
} from "@werft-ai/platform";
import { SlackRateLimitedError } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/**
 * Asks Slack once more what the writers are that keep a wait from going on
 * only because Slack did not say when their posts were taken. Only its answer
 * is kept: the wait is judged by it as any other, where waits are.
 */
export async function checkWaitAuthors(deps: {
  store: WaitAuthorStore;
  ask(
    agent: { workspaceId: string; agentId: string },
    authors: AskedAuthor[],
  ): Promise<AuthorStanding[]>;
  logger: Pick<SlackInboxLogger, "info" | "warn">;
  limit: number;
}): Promise<void> {
  try {
    for (let at = 0; at < deps.limit; at += 1) {
      const check = await deps.store.claimNext();
      if (check === null) return;
      const asked = await deps.store.authorsOf(check);
      let standings: AuthorStanding[] = [];
      try {
        standings = await deps.ask(check, asked);
      } catch (error) {
        if (!(error instanceof SlackRateLimitedError)) throw error;
        await deps.store.putOff(check, error.retryAfterSeconds * 1000);
      }
      await deps.store.settle(check, asked, standings);
      deps.logger.info("Writers a wait stands on were asked about again", {
        wait_id: check.waitId,
        checks: check.checks,
        asked: asked.length,
        known: standings.filter(({ standing }) => standing !== "unknown")
          .length,
      });
    }
  } catch (error) {
    // The pass's other work goes on; the wait is asked for again, or ends.
    deps.logger.warn("A wait's writers were not asked about", {
      error: messageOf(error),
    });
  }
}
