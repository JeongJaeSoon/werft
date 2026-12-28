import type { SessionPlaceOf } from "../../access-control/index.ts";

/**
 * Has Slack asked, where what is kept is too old to go by, who reads the
 * channels a session's answers land in: whether another organization shares
 * them, who is in them and whether anyone there is a guest. Waits as long as
 * one Slack call may take and no longer; what is not known by then is read on
 * behind it, and reads as not known until it is kept.
 */
export interface SessionPlaceReaders {
  settle(of: SessionPlaceOf): Promise<void>;
}
