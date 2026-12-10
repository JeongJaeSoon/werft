import type { MentionTurnRetryStore } from "./mention-turn-retry-store.ts";

/**
 * Lets go of up to `limit` unanswered inputs past their keep, logging how
 * many: a count alone, no text and no one's name. Answers 1 when it failed,
 * for the pass's `failed`, and 0 otherwise.
 */
export async function letGoUnansweredInputs(deps: {
  retries: Pick<MentionTurnRetryStore, "forgetUnanswered">;
  at: Date;
  limit: number;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
}): Promise<0 | 1> {
  try {
    const forgotten = await deps.retries.forgetUnanswered(deps.at, deps.limit);
    if (forgotten > 0) {
      deps.logger.info("Unanswered inputs let go past their keep", {
        forgotten,
      });
    }
    return 0;
  } catch (error) {
    deps.logger.warn("Unanswered inputs not let go; tried again", {
      error_name: error instanceof Error ? error.name : "UnknownError",
    });
    return 1;
  }
}
