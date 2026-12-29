import { type Database, nameEarlierNotices } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";

const PAGE = 5_000;
/** A replica of the image before may still write such rows while it ends. */
const AGAIN_MS = 10 * 60_000;

/**
 * Names the notices an earlier image put up (`nameEarlierNotices`), a page
 * each call: through the outbox once, and once more a while later. What fails
 * holds no pass back; its page is read again.
 */
export function earlierNoticeNames(
  db: Database,
  logger: Pick<StructuredLogger, "warn">,
  now: () => number = Date.now,
): () => Promise<void> {
  let after: string | null = null;
  let walks = 2;
  let from = 0;
  return async () => {
    if (walks === 0 || now() < from) return;
    try {
      after = await nameEarlierNotices(db, after, PAGE);
    } catch (error) {
      logger.warn("Earlier Slack notices could not be named; trying again", {
        error_name: error instanceof Error ? error.name : typeof error,
      });
      return;
    }
    if (after !== null) return;
    walks -= 1;
    from = now() + AGAIN_MS;
  };
}
