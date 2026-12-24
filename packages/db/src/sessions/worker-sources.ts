import type { RoutinesParticipation } from "./cut-turn-retry.ts";
import type { ContinuationSources } from "./parked-group.ts";
import type { FollowSources } from "./release-follow.ts";
import type { HandoffSources } from "./turn-handoff.ts";

/** The surface's and the routines' parts a worker's side of a session reads through. */
export type WorkerSources = HandoffSources &
  ContinuationSources &
  RoutinesParticipation &
  FollowSources;
