import { createPostgresWaitArmStore, type Database } from "@werft-ai/db";
import { createFollowReviews } from "@werft-ai/platform";

export const wireFollowReviews = (
  db: Database,
  logger: Parameters<typeof createFollowReviews>[0]["logger"],
) => createFollowReviews({ store: createPostgresWaitArmStore(db), logger });
