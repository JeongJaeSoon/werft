// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export {
  type GivingDeps,
  type GivingToolName,
  givingTools,
  type ShownHandoff,
  showsOthersWork,
} from "./giving-tools.ts";
export { ASKED_IN_TASK } from "./handoff-confirmation.ts";
export type { HandoffLine } from "./handoff-line.ts";
export { type HandingTurn, toldCovers } from "./handoff-rules.ts";
export type { WorkStops } from "./stop-work.ts";
