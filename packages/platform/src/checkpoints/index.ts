// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.

export { createGate } from "./bundle-throttle.ts";
export type { PushBundlesResult } from "./checkpoint-push-source.ts";
export type { RestorePlanResult } from "./checkpoint-restore.ts";
export type {
  CheckpointRequestDecision,
  PushSourceResult,
  RestoreFallback,
  RestorePlan,
  SessionOutputBodyResult,
  SessionOutputsResult,
} from "./checkpoint-service.ts";
export { sessionObjectPrefix } from "./checkpoint-service.ts";
export { own } from "./checkpoint-support.ts";
export { checkpointPendingReason } from "./durability.ts";
