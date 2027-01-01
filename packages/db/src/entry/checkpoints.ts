import { createCheckpointHistorySource as createCheckpointHistoryWith } from "../checkpoints/checkpoint-history.ts";
import type { Database } from "../queries.ts";
import { withheldChanges } from "../surface/withheld-files.ts";

export {
  listSlotHoldingWorkerSessions,
  listUnreleasedLaunchImages,
  listUpgradeSessions,
  type RuntimeFingerprint,
} from "../checkpoints/checkpoint-runtime.ts";
export * from "../checkpoints/checkpoint-store.ts";

/** A session's checkpoints, which name no file that nobody is given. */
export const createCheckpointHistorySource = (db: Database) =>
  createCheckpointHistoryWith(db, withheldChanges);
