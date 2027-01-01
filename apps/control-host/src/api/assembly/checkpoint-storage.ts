import { isObjectStoreUnreachable } from "@werft-ai/storage";
import {
  createApiCheckpoints,
  extensionBundleObjects,
  giveUpLostCheckpointsAtStart,
} from "../checkpoints.ts";
import { deletionRecordsAtStart } from "../deletion-records.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type CheckpointStorage = Awaited<
  ReturnType<typeof wireCheckpointStorage>
>;

/** The checkpoints and what else the checkpoint bucket holds. */
export async function wireCheckpointStorage(
  parts: Environment & Databases & Catalog,
) {
  const {
    checkpointStorage,
    startupWait,
    db,
    logger,
    checkpointGitMemoryBytes,
    installationConfig,
  } = parts;
  if (checkpointStorage !== "disabled") {
    await startupWait(
      "object store",
      () => giveUpLostCheckpointsAtStart(checkpointStorage, db, logger),
      isObjectStoreUnreachable,
    );
  }
  const deletionRecords = await deletionRecordsAtStart({
    objects: extensionBundleObjects(checkpointStorage),
    db,
    startupWait,
    logger,
  });
  const checkpoints = createApiCheckpoints(
    db,
    checkpointStorage,
    checkpointGitMemoryBytes,
    () => installationConfig.get("checkpoint_workspace_limit_bytes"),
  );
  // Kept in the checkpoint bucket; without one the routes are absent.
  const skillObjects = extensionBundleObjects(checkpointStorage);
  return { deletionRecords, checkpoints, skillObjects };
}
