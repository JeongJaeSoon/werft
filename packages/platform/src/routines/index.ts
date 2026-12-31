// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { hiddenWords } from "./hidden-words.ts";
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
export { ownWorkAnswer } from "./own-work-how-to.ts";
export type { RoutineCards } from "./routine-cards.ts";
export { RUN_REASON_WORDS } from "./routine-reasons.ts";
export {
  nextRunAt,
  readRoutineSchedule,
  routineCounts,
} from "./routine-schedule.ts";
export {
  type ScheduledWorkArgs,
  scheduledWorkTool,
  type TalkWorkArgs,
  talkWorkTool,
} from "./scheduled-work-definition.ts";
export {
  CHANNEL_NOT_THERE,
  COVERS_READ_SO,
  cardUp,
  DONE_NOW,
  listZone,
  localTime,
  type NamedChannel,
  newRoutineUp,
  ROUTINES_READ_SO,
  type RoutineLastRun,
  type RoutinesCovered,
  routineChangesOf,
  routinePages,
  type ToldRoutine,
  toldChannelNames,
  toldRoutine,
} from "./told-routines.ts";
export {
  clockNote,
  instantOf,
  localDateTimeAt,
  resolvedTimeZone,
  zonedTimeText,
} from "./zoned-time.ts";
