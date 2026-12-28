/** A post of Werft's own to take down: where it is, and nothing of what it says. */
export type SurfacePostRemoval = {
  id: string;
  workspaceId: string;
  appId: string;
  /** A person's account for a direct message, as its row had it. */
  channelId: string;
  messageTs: string;
};

/** How long a post that will not go is tried before it is left. */
export const SURFACE_POST_REMOVAL_KEPT_DAYS = 30;

/**
 * The notices whose session was emptied, still to be taken down. Taking one
 * down twice does no harm, so a claim is a wait and not a lease with a token.
 */
export interface SurfacePostRemovalStore {
  /**
   * The next one due, set back by the wait its failure costs, longer each
   * time. Those of a removed app, and those tried for too long, go first.
   */
  next(): Promise<SurfacePostRemoval | null>;
  /** It is down, or there is nothing to take down. */
  done(id: string): Promise<void>;
  /** The channel asked for this long a wait. */
  waits(id: string, waitMs: number): Promise<void>;
}
