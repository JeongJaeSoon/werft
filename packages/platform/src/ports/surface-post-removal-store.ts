import type { SlackNoticeName } from "@werft-ai/contracts";

/**
 * A post of Werft's own whose session was emptied: where it is, and nothing of
 * what it said.
 */
export type SurfacePostRemoval = {
  id: string;
  workspaceId: string;
  appId: string;
  /** A person's account for a direct message, as its row had it. */
  channelId: string;
  messageTs: string;
  /** What it says from now on, with nothing under it; null: it goes. */
  says: { tells: SlackNoticeName; text: string } | null;
};

/** How long a post that will not go is tried before it is left. */
export const SURFACE_POST_REMOVAL_KEPT_DAYS = 30;

/**
 * The notices whose session was emptied, still to be taken down or to say less.
 * Doing either twice does no harm, so a claim is a wait and not a lease with a token.
 */
export interface SurfacePostRemovalStore {
  /**
   * The next one due, set back by the wait its failure costs, longer each
   * time. Those of a removed app, and those tried for too long, go first.
   */
  next(): Promise<SurfacePostRemoval | null>;
  /** It is done, or there is no post any more. */
  done(id: string): Promise<void>;
  /** The channel asked for this long a wait. */
  waits(id: string, waitMs: number): Promise<void>;
}
