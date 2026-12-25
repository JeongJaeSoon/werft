import type { RoutinesParticipation } from "./cut-turn-retry.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import type { ContinuationSources, ExpiredWaitLine } from "./parked-group.ts";
import type { FollowSources } from "./release-follow.ts";
import type { HandoffSources } from "./turn-handoff.ts";

/** The surface's and the routines' parts a worker's side of a session reads through. */
export type WorkerSources = HandoffSources &
  ContinuationSources &
  OutsideStopParticipation &
  RoutinesParticipation &
  ExpiredWaitLine &
  FollowSources;
