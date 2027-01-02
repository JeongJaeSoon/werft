import type { RoutineCardAct, RoutineSchedule } from "@werft-ai/contracts";

export type SurfaceRoutineWords = {
  name: string;
  instructions: string;
  schedule: RoutineSchedule;
  time_zone: string;
};

/** A routine's card as its row keeps it, written again whenever it changes. */
export type SurfaceRoutineCard = {
  id: string;
  act: RoutineCardAct;
  version: number;
  /** The routine as it is; null for one nobody made yet. */
  before: SurfaceRoutineWords | null;
  after: SurfaceRoutineWords;
  /** Its results go in the card's own channel (null) or another. */
  channel_id: string | null;
  in_thread: boolean;
  /** Its results go to the agent's talk with its team, in no channel. */
  in_team_talk?: true;
  /** Set once pressed: by whom, where their Slack account is known. */
  done?: { by: string | null };
};
