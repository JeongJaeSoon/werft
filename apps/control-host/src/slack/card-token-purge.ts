import { type Database, purgeSlackCardTokens } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { messageOf } from "@werft-ai/platform";

/**
 * Destroys the bot tokens kept for deleted agents' cards once those are drawn
 * or their time is over. The Slack role runs it, and the reconciler too, so
 * they go while the Slack role is down. A failure leaves the pass alone.
 */
export async function cardTokenPurgeStep(
  db: Database,
  logger: Pick<StructuredLogger, "info" | "warn">,
): Promise<void> {
  try {
    const purged = await purgeSlackCardTokens(db);
    if (purged > 0) {
      logger.info("Bot tokens kept for deleted agents' cards destroyed", {
        purged,
      });
    }
  } catch (error) {
    logger.warn("Bot tokens kept for deleted agents' cards not destroyed", {
      error: messageOf(error),
    });
  }
}
