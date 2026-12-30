// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { keptOffChannel } from "./kept-off-channel.ts";
export {
  type LookAroundChangeReader,
  type LookAroundTargetReader,
  type LookAroundTargetReading,
  type LookAroundTargetScope,
  type LookAroundTargetVerdict,
  lookAroundTargetVerdict,
} from "./look-around-target-check.ts";
export {
  LOOK_AROUND_CHANGE_UNREAD,
  type LookAroundProposalSkip,
  type LookAroundTargetChange,
  lookAroundTargetKey,
} from "./look-around-targets.ts";
export { RUN_REASON_WORDS } from "./routine-reasons.ts";
export {
  nextRunAt,
  readRoutineSchedule,
  routineCounts,
} from "./routine-schedule.ts";
export {
  clockNote,
  instantOf,
  localDateTimeAt,
  resolvedTimeZone,
  zonedTimeText,
} from "./zoned-time.ts";
