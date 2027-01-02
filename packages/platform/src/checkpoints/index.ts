// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.

export { createGate } from "./bundle-throttle.ts";
export {
  HANDED_FILES_OBJECT_DIRECTORY,
  MESSAGE_FILES_OBJECT_DIRECTORY,
  UPLOADS_OBJECT_PREFIX,
  type UploadsPurge,
} from "./checkpoint-collector.ts";
export {
  isStored,
  type SessionOutputBodyResult,
  type SessionOutputsResult,
} from "./checkpoint-outputs.ts";
export type { RestorePlanResult } from "./checkpoint-restore.ts";
export type {
  CheckpointRequestDecision,
  RestoreFallback,
  RestorePlan,
} from "./checkpoint-service.ts";
export { sessionObjectPrefix } from "./checkpoint-service.ts";
export { own } from "./checkpoint-support.ts";
export { checkpointPendingReason } from "./durability.ts";
export type { WithheldFilesReader } from "./ports/withheld-files.ts";
